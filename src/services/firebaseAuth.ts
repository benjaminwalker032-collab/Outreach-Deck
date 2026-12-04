import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  type User,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import { parseJsonResponse } from './apiJson.ts';

export const WORKSPACE_SCOPES = [
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.send',
] as const;

const SCOPE_LABELS: Record<string, string> = {
  'https://www.googleapis.com/auth/spreadsheets': 'Google Sheets',
  'https://www.googleapis.com/auth/gmail.readonly': 'Gmail Read',
  'https://www.googleapis.com/auth/gmail.send': 'Gmail Send',
};

export interface WorkspaceTokenVerification {
  valid: boolean;
  email?: string;
  grantedScopes: string[];
  missingScopes: string[];
  missingLabels: string[];
  error?: string;
}

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);

let isSigningIn = false;
// Strictly in-memory OAuth access token (never localStorage/sessionStorage)
let cachedAccessToken: string | null = null;

export function normalizeLoginHint(loginHint?: unknown): string | undefined {
  if (typeof loginHint !== 'string') return undefined;
  const trimmed = loginHint.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) return undefined;
  return trimmed;
}

export function createWorkspaceProvider(loginHint?: unknown): GoogleAuthProvider {
  const provider = new GoogleAuthProvider();
  for (const scope of WORKSPACE_SCOPES) {
    provider.addScope(scope);
  }
  const params: Record<string, string> = {
    prompt: 'select_account consent',
    include_granted_scopes: 'true',
  };
  const cleanHint = normalizeLoginHint(loginHint);
  if (cleanHint) {
    params.login_hint = cleanHint;
  }
  provider.setCustomParameters(params);
  return provider;
}

export function formatWorkspaceAuthError(
  err: unknown,
  targetEmail?: string
): string {
  const code = (err as { code?: string })?.code || '';
  const rawMessage = err instanceof Error ? err.message : String(err || '');
  const lower = rawMessage.toLowerCase();
  const accountLabel = targetEmail || 'this Google account';

  if (code === 'auth/popup-blocked') {
    return 'Sign-in popup was blocked by your browser. Please allow popups for this site and try again.';
  }
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return `Google sign-in popup was closed before completing. If Google displayed "Access blocked / 403 access_denied" for ${accountLabel}, add ${accountLabel} as a Test User in Google Cloud Console (OAuth consent screen for project ${firebaseConfig.projectId}).`;
  }
  if (code === 'auth/unauthorized-domain') {
    const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';
    return `This domain (${host}) is not authorized in Firebase Auth for project ${firebaseConfig.projectId}.`;
  }
  if (
    code === 'auth/account-exists-with-different-credential' ||
    code === 'auth/user-mismatch' ||
    code === 'auth/credential-already-in-use'
  ) {
    return `Could not switch directly to ${accountLabel} while another session was active. Click Sign Out first, then sign in with ${accountLabel}.`;
  }
  if (code === 'auth/operation-not-allowed') {
    return 'Google Sign-In is not enabled in Firebase Authentication for this project.';
  }
  if (code === 'auth/network-request-failed') {
    return 'Network error while connecting to Google authentication. Check your connection and retry.';
  }
  if (lower.includes('access_denied') || lower.includes('verification') || lower.includes('403')) {
    return `Google blocked access for ${accountLabel} (403 access_denied). If the OAuth consent screen for project ${firebaseConfig.projectId} is in Testing mode, add ${accountLabel} under Test Users in Google Cloud Console.`;
  }
  return rawMessage || 'Google sign-in failed.';
}

export async function verifyWorkspaceToken(
  token: string,
  fetchFn: typeof fetch = fetch
): Promise<WorkspaceTokenVerification> {
  if (!token) {
    return {
      valid: false,
      grantedScopes: [],
      missingScopes: [...WORKSPACE_SCOPES],
      missingLabels: WORKSPACE_SCOPES.map((s) => SCOPE_LABELS[s] || s),
      error: 'No Google Workspace access token was returned.',
    };
  }

  try {
    const res = await fetchFn(
      `https://www.googleapis.com/oauth2/v3/tokeninfo?access_token=${encodeURIComponent(token)}`
    );
    if (!res.ok) {
      return {
        valid: false,
        grantedScopes: [],
        missingScopes: [...WORKSPACE_SCOPES],
        missingLabels: WORKSPACE_SCOPES.map((s) => SCOPE_LABELS[s] || s),
        error: `Google OAuth token verification failed (${res.status}). Please sign in again and grant all requested permissions.`,
      };
    }

    const data = await parseJsonResponse<{
      email?: string;
      scope?: string;
      expires_in?: string | number;
    }>(res, 'Google OAuth tokeninfo');

    const grantedScopes = (data.scope || '')
      .split(/\s+/)
      .map((s) => s.trim())
      .filter(Boolean);

    const hasFullMail = grantedScopes.includes('https://mail.google.com/');
    const missingScopes = WORKSPACE_SCOPES.filter((reqScope) => {
      if (grantedScopes.includes(reqScope)) return false;
      if (reqScope.startsWith('https://www.googleapis.com/auth/gmail.') && hasFullMail) {
        return false;
      }
      return true;
    });

    return {
      valid: true,
      email: data.email,
      grantedScopes,
      missingScopes,
      missingLabels: missingScopes.map((s) => SCOPE_LABELS[s] || s),
    };
  } catch {
    // If tokeninfo endpoint cannot be reached (e.g. restrictive network), defer validation to Gmail API call
    return {
      valid: true,
      grantedScopes: [],
      missingScopes: [],
      missingLabels: [],
    };
  }
}

export const initAuth = (
  onAuthSuccess?: (user: User, token: string | null) => void,
  onAuthFailure?: () => void
) => {
  return onAuthStateChanged(auth, (user: User | null) => {
    if (isSigningIn) {
      // Wait for googleSignIn() to complete so stale cached tokens are never paired with a newly switched user
      return;
    }
    if (user) {
      if (cachedAccessToken) {
        onAuthSuccess?.(user, cachedAccessToken);
      } else {
        // User has Firebase session, but Workspace access token needs interactive refresh
        onAuthSuccess?.(user, null);
      }
    } else {
      cachedAccessToken = null;
      onAuthFailure?.();
    }
  });
};

export const googleSignIn = async (
  loginHint?: unknown
): Promise<{
  user: User;
  accessToken: string;
}> => {
  const cleanHint = normalizeLoginHint(loginHint);
  const provider = createWorkspaceProvider(cleanHint);
  try {
    isSigningIn = true;
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error(
        `Could not obtain Google Workspace access token for ${cleanHint || result.user.email || 'this account'}. Make sure all Gmail and Google Sheets permissions are checked during sign-in.`
      );
    }
    cachedAccessToken = credential.accessToken;
    return { user: result.user, accessToken: cachedAccessToken };
  } catch (err: unknown) {
    throw new Error(formatWorkspaceAuthError(err, cleanHint));
  } finally {
    isSigningIn = false;
  }
};

export const getAccessToken = (): string | null => cachedAccessToken;

export const clearAccessToken = (): void => {
  cachedAccessToken = null;
};

export const logout = async (): Promise<void> => {
  await auth.signOut();
  cachedAccessToken = null;
};
