import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  FileSpreadsheet,
  Globe,
  Inbox,
  LayoutDashboard,
  Mail,
  Menu,
  Moon,
  Settings,
  Sun,
  X,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import {
  clearAccessToken,
  getAccessToken,
  googleSignIn,
  initAuth,
  logout,
  normalizeLoginHint,
  verifyWorkspaceToken,
} from './services/firebaseAuth.ts';
import {
  appendActivityLogToSheet,
  appendOriginalDataRows,
  deleteSitesFromSpreadsheet,
  ensureFinalResultsTab,
  ensureOutreachMasterTab,
  isFinalizedDealSite,
  readMasterRows,
  syncMasterRowsToSheet,
  upsertFinalResultsToSheet,
  verifyAndArchiveDealInSpreadsheet,
  writeFinalReportTab,
  type SpreadsheetMetadata,
} from './services/googleSheets.ts';
import {
  extractEmailAddress,
  fetchThreadReplies,
  findOutreachDraft,
  getGmailProfile,
  inspectGmailThreadForReply,
  sendGmailEmail,
} from './services/gmailService.ts';
import {
  buildHtmlResponseError,
  parseJsonResponse,
  tryParseJsonObject,
} from './services/apiJson.ts';
import {
  buildFollowUpDraftText,
  buildSuggestedInboxReplyDraft,
  computeDealStatus,
  computeFinalReport,
  computeRandomQueueDelayMs,
  DEFAULT_SETTINGS,
  deduplicateAndBuildRows,
  detectStageLabelFromEmail,
  evaluateNegotiationReplyTransition,
  extractTemplateSignatureSnippet,
  getDailyStatsPKT,
  isRegeneratableDraft,
  mergeEmailHistory,
  mergeSheetAndAppSites,
  personalizeTemplate,
  regenerateOutreachDraft,
  type ImportedSiteInput,
} from './services/outreachUtils.ts';
import { addDaysPKT, formatPKTDateTime } from './shared/timezone.ts';
import {
  buildDealConfirmationEmail,
  buildStage1NegotiationEmail,
  buildStage2NegotiationEmail,
  buildStage3NegotiationEmail,
  calculateStage1Offer,
  calculateStage2Offer,
  DEFAULT_STAGE_TEMPLATES,
  parseNegotiationAmount,
} from './shared/negotiationUtils.ts';
import { normalizeCountryName } from './shared/countryUtils.ts';
import {
  formatCategoriesString,
  getSiteCategories,
  isIncompleteResearch,
  isResearchCompleted,
  mergeCategories,
  parseCategories,
} from './shared/researchCategories.ts';
import { isValidOutreachEmail } from './shared/urlUtils.ts';
import { classifyEmailReplyDeterministically } from './shared/replyClassifier.ts';
import type {
  ActivityLogEntry,
  EmailHistoryEntry,
  EmailHistoryStageLabel,
  FitScore,
  GeminiModelId,
  GeminiStatusInfo,
  GmailReplyItem,
  OriginalDataRow,
  OutreachDraft,
  OutreachSettings,
  ReplyStatus,
  SheetConfig,
  WebsiteRow,
} from './shared/types.ts';
import { ConfirmModal } from './components/ConfirmModal.tsx';
import { ImportSheetModal } from './components/ImportSheetModal.tsx';
import { DashboardView } from './components/DashboardView.tsx';
import { WebsitesTableView } from './components/WebsitesTableView.tsx';
import { ResearchQueueView } from './components/ResearchQueueView.tsx';
import { EmailOutreachView } from './components/EmailOutreachView.tsx';
import { InboxRepliesView } from './components/InboxRepliesView.tsx';
import { FinalReportView } from './components/FinalReportView.tsx';
import { SettingsView } from './components/SettingsView.tsx';

type NavTab =
  | 'dashboard'
  | 'websites'
  | 'research'
  | 'outreach'
  | 'inbox'
  | 'report'
  | 'settings';

const STORAGE_KEY = 'outreachdesk_workspace_v1';

interface PersistedWorkspace {
  sites: WebsiteRow[];
  originalRows: OriginalDataRow[];
  drafts: OutreachDraft[];
  replies: GmailReplyItem[];
  activityLog: ActivityLogEntry[];
  settings: OutreachSettings;
  sheetConfig: SheetConfig;
  hasCompletedInitialResearch?: boolean;
}

const DEFAULT_SHEET_CONFIG: SheetConfig = {
  spreadsheetId: '',
  spreadsheetTitle: '',
  sourceTabName: '',
  workingTabName: 'Outreach Master',
  originalDataTabName: 'Original Data',
  finalReportTabName: 'Final Report',
  finalResultsTabName: 'Final Results',
  activityLogTabName: 'Activity Log',
  lastSyncedPKT: '',
  lastSyncStatus: 'idle',
  lastSyncError: '',
};

function loadInitialWorkspace(): PersistedWorkspace {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PersistedWorkspace>;
      const savedSettings = parsed.settings || ({} as Partial<OutreachSettings>);
      const isLegacyEditorialBody =
        typeof savedSettings.englishBody === 'string' &&
        savedSettings.englishBody.trim().startsWith('Hello {{domain}} Editorial Team,');
      const hasLegacyHiDomain =
        typeof savedSettings.englishBody === 'string' &&
        /^Hi\s+\{\{domain\}\}\s*,/im.test(savedSettings.englishBody.trimStart());
      const migratedEnglishBody = isLegacyEditorialBody
        ? DEFAULT_SETTINGS.englishBody
        : hasLegacyHiDomain
          ? savedSettings.englishBody!.replace(/^Hi\s+\{\{domain\}\}\s*,/im, 'Hi {{greetingName}},')
          : savedSettings.englishBody;
      const isLegacyDefaultSubject =
        savedSettings.englishSubject === 'Guest Post Collaboration Opportunity — {{domain}}';

      const mergedSettings: OutreachSettings = {
        ...DEFAULT_SETTINGS,
        ...savedSettings,
        ...(migratedEnglishBody !== undefined ? { englishBody: migratedEnglishBody } : {}),
        ...(isLegacyDefaultSubject
          ? { englishSubject: DEFAULT_SETTINGS.englishSubject }
          : {}),
        // Strict manual approval: Gemini & sync never auto-send emails
        autoNegotiateStage1: false,
        autoNegotiateStage2: false,
        autoNegotiateStage3: false,
        autoDealConfirmation: false,
        requireFollowUpApproval: true,
      };

      const isArchived = (s: WebsiteRow) =>
        s.negotiationStage === 'Spreadsheet Archived' ||
        Boolean(s.spreadsheetVerifiedAtPKT);

      const rawRestoredSites = (parsed.sites || []).map((s) => {
        const cats = getSiteCategories(s);
        return {
          ...s,
          categories: cats,
          category: formatCategoriesString(cats),
          ...(s.researchStatus === 'In Progress'
            ? { researchStatus: 'Pending' as const }
            : {}),
        };
      });
      const activeCount = rawRestoredSites.filter((s) => !isArchived(s)).length;
      let activeSeq = 1;
      let archivedSeq = activeCount + 1;
      const restoredSites = rawRestoredSites.map((s) => ({
        ...s,
        no: isArchived(s) ? archivedSeq++ : activeSeq++,
      }));

      return {
        sites: restoredSites,
        originalRows: parsed.originalRows || [],
        drafts: parsed.drafts || [],
        replies: parsed.replies || [],
        activityLog: parsed.activityLog || [],
        settings: mergedSettings,
        sheetConfig: { ...DEFAULT_SHEET_CONFIG, ...(parsed.sheetConfig || {}) },
        hasCompletedInitialResearch: Boolean(parsed.hasCompletedInitialResearch),
      };
    }
  } catch {
    // Fallback to clean workspace
  }
  return {
    sites: [],
    originalRows: [],
    drafts: [],
    replies: [],
    activityLog: [],
    settings: DEFAULT_SETTINGS,
    sheetConfig: DEFAULT_SHEET_CONFIG,
    hasCompletedInitialResearch: false,
  };
}

export default function App() {
  const initial = useMemo(() => loadInitialWorkspace(), []);

  const [activeTab, setActiveTab] = useState<NavTab>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      const saved = localStorage.getItem('outreachdesk_theme');
      if (saved === 'dark' || saved === 'light') return saved;
      if (
        typeof document !== 'undefined' &&
        document.documentElement.classList.contains('dark')
      ) {
        return 'dark';
      }
      if (
        typeof window !== 'undefined' &&
        window.matchMedia('(prefers-color-scheme: dark)').matches
      ) {
        return 'dark';
      }
    } catch {
      // Ignore storage access errors
    }
    return 'light';
  });

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('dark', theme === 'dark');
    root.style.colorScheme = theme;
    try {
      localStorage.setItem('outreachdesk_theme', theme);
    } catch {
      // Ignore storage access errors
    }
  }, [theme]);

  const toggleTheme = () => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  };

  const [sites, setSites] = useState<WebsiteRow[]>(initial.sites);
  const [originalRows, setOriginalRows] = useState<OriginalDataRow[]>(
    initial.originalRows
  );
  const [drafts, setDrafts] = useState<OutreachDraft[]>(initial.drafts);
  const [replies, setReplies] = useState<GmailReplyItem[]>(initial.replies);
  const [activityLog, setActivityLog] = useState<ActivityLogEntry[]>(
    initial.activityLog
  );
  const [settings, setSettings] = useState<OutreachSettings>(initial.settings);
  const [sheetConfig, setSheetConfig] = useState<SheetConfig>(initial.sheetConfig);

  // Google Workspace Auth state (access token strictly in memory)
  const [authUser, setAuthUser] = useState<User | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(getAccessToken());
  const [connectedGmail, setConnectedGmail] = useState<string | null>(null);
  const [isLoggingIn, setIsLoggingIn] = useState(false);

  // Operational state
  const [importOpen, setImportOpen] = useState(false);
  const [toast, setToast] = useState<{ type: 'info' | 'error'; text: string } | null>(
    null
  );
  const [syncingSheet, setSyncingSheet] = useState(false);
  const [savingFinalResults, setSavingFinalResults] = useState(false);
  const [writingReport, setWritingReport] = useState(false);
  const [isResearching, setIsResearching] = useState(false);
  const [hasCompletedInitialResearch, setHasCompletedInitialResearch] = useState<boolean>(
    Boolean(initial.hasCompletedInitialResearch)
  );
  const [researchProgress, setResearchProgress] = useState({
    current: 0,
    total: 0,
    currentDomain: '',
  });
  const stopResearchRef = useRef(false);

  const [draftLoadStatus, setDraftLoadStatus] = useState('');
  const [isSyncingReplies, setIsSyncingReplies] = useState(false);
  const [sendingDraftId, setSendingDraftId] = useState<string | null>(null);
  const sendingDraftIdRef = useRef<string | null>(null);
  sendingDraftIdRef.current = sendingDraftId;
  const [autoQueuePaused, setAutoQueuePaused] = useState(false);
  const autoQueuePausedRef = useRef(false);
  autoQueuePausedRef.current = autoQueuePaused;
  const [queueNowMs, setQueueNowMs] = useState(() => Date.now());
  const [queueTick, setQueueTick] = useState(0);
  const lastAutoSendAtMsRef = useRef<number>(0);
  const autoQueueProcessingRef = useRef(false);
  const [templateRevision, setTemplateRevision] = useState(0);

  const [geminiStatus, setGeminiStatus] = useState<GeminiStatusInfo>(() => ({
    status: 'untested',
    model: initial.settings.geminiModel || 'gemini-4-hydrogen',
    message: 'Not tested yet. Click Test Gemini Connection to verify live API access.',
  }));
  const geminiTestInFlightRef = useRef(false);
  const [generatingAiDraftId, setGeneratingAiDraftId] = useState<string | null>(null);
  const [isGeneratingAiBatch, setIsGeneratingAiBatch] = useState(false);
  const [translatingReplyId, setTranslatingReplyId] = useState<string | null>(null);

  // Refs for async send loops & callbacks so paced sends never read stale state
  const sitesRef = useRef(sites);
  sitesRef.current = sites;
  const draftsRef = useRef(drafts);
  draftsRef.current = drafts;
  const updateDraftsState = (
    updater: (prev: OutreachDraft[]) => OutreachDraft[]
  ) => {
    const next = updater(draftsRef.current);
    draftsRef.current = next;
    setDrafts(next);
  };
  const activityLogRef = useRef(activityLog);
  activityLogRef.current = activityLog;
  const accessTokenRef = useRef(accessToken);
  accessTokenRef.current = accessToken;
  const connectedGmailRef = useRef(connectedGmail);
  connectedGmailRef.current = connectedGmail;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const sheetConfigRef = useRef(sheetConfig);
  sheetConfigRef.current = sheetConfig;

  const [nowPKTLabel, setNowPKTLabel] = useState(() => formatPKTDateTime(new Date()));

  const [confirmState, setConfirmState] = useState<{
    open: boolean;
    title: string;
    description: string;
    details?: string[];
    confirmLabel?: string;
    tone?: 'primary' | 'warning' | 'danger';
    checkboxLabel?: string;
    checkboxDefaultChecked?: boolean;
    onConfirm: (checked?: boolean) => void;
  }>({
    open: false,
    title: '',
    description: '',
    onConfirm: () => {},
  });

  // Keep PKT clock fresh
  useEffect(() => {
    const timer = setInterval(() => {
      setNowPKTLabel(formatPKTDateTime(new Date()));
    }, 15000);
    return () => clearInterval(timer);
  }, []);

  // Persist workspace metadata (never tokens)
  useEffect(() => {
    try {
      const payload: PersistedWorkspace = {
        sites,
        originalRows,
        drafts,
        replies,
        activityLog: activityLog.slice(0, 300),
        settings,
        sheetConfig,
        hasCompletedInitialResearch,
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota issues
    }
  }, [
    sites,
    originalRows,
    drafts,
    replies,
    activityLog,
    settings,
    sheetConfig,
    hasCompletedInitialResearch,
  ]);

  // Initialize Firebase Auth listener
  useEffect(() => {
    const unsub = initAuth(
      (user, token) => {
        setAuthUser(user);
        setAccessToken(token);
        if (token && user.email) {
          setConnectedGmail(user.email);
        }
      },
      () => {
        setAuthUser(null);
        setAccessToken(null);
        setConnectedGmail(null);
      }
    );
    return () => unsub();
  }, []);

  const showToast = (text: string, type: 'info' | 'error' = 'info') => {
    setToast({ text, type });
    setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 6000);
  };

  const handleUpdateSettings = (patch: Partial<OutreachSettings>) => {
    const previousModel = settingsRef.current.geminiModel;
    const nextSettings: OutreachSettings = {
      ...settingsRef.current,
      ...patch,
      autoNegotiateStage1: false,
      autoNegotiateStage2: false,
      autoNegotiateStage3: false,
      autoDealConfirmation: false,
      requireFollowUpApproval: true,
    };
    settingsRef.current = nextSettings;
    setSettings(nextSettings);

    const templateKeysUpdated = (
      [
        'stage1Subject',
        'stage1Body',
        'stage2Subject',
        'stage2Body',
        'stage3Subject',
        'stage3Body',
        'dealConfirmationSubject',
        'dealConfirmationBody',
        'englishSubject',
        'englishBody',
      ] as const
    ).some((key) => patch[key] !== undefined);

    if (templateKeysUpdated) {
      setDraftLoadStatus('');
      try {
        localStorage.removeItem('outreachdesk_template_cache');
      } catch {
        // Ignore storage errors
      }
      setTemplateRevision((r) => r + 1);
    }

    if (patch.geminiModel && patch.geminiModel !== previousModel) {
      setGeminiStatus({
        status: 'untested',
        model: patch.geminiModel,
        message: `Model changed to ${patch.geminiModel}. Click Test Gemini Connection to verify.`,
      });
    }
  };

  const handleRefreshTemplates = () => {
    let savedPatch: Partial<OutreachSettings> = {};
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<PersistedWorkspace>;
        if (parsed.settings) {
          savedPatch = parsed.settings;
        }
      }
      localStorage.removeItem('outreachdesk_template_cache');
    } catch {
      // Fall back to in-memory settings
    }

    const cur = settingsRef.current;
    const nextSettings: OutreachSettings = {
      ...cur,
      stage1Subject:
        cur.stage1Subject ||
        savedPatch.stage1Subject ||
        DEFAULT_STAGE_TEMPLATES.stage1Subject,
      stage1Body:
        cur.stage1Body ||
        savedPatch.stage1Body ||
        DEFAULT_STAGE_TEMPLATES.stage1Body,
      stage2Subject:
        cur.stage2Subject ||
        savedPatch.stage2Subject ||
        DEFAULT_STAGE_TEMPLATES.stage2Subject,
      stage2Body:
        cur.stage2Body ||
        savedPatch.stage2Body ||
        DEFAULT_STAGE_TEMPLATES.stage2Body,
      stage3Subject:
        cur.stage3Subject ||
        savedPatch.stage3Subject ||
        DEFAULT_STAGE_TEMPLATES.stage3Subject,
      stage3Body:
        cur.stage3Body ||
        savedPatch.stage3Body ||
        DEFAULT_STAGE_TEMPLATES.stage3Body,
      dealConfirmationSubject:
        cur.dealConfirmationSubject ||
        savedPatch.dealConfirmationSubject ||
        DEFAULT_STAGE_TEMPLATES.dealConfirmationSubject,
      dealConfirmationBody:
        cur.dealConfirmationBody ||
        savedPatch.dealConfirmationBody ||
        DEFAULT_STAGE_TEMPLATES.dealConfirmationBody,
      englishSubject:
        cur.englishSubject ||
        savedPatch.englishSubject ||
        DEFAULT_SETTINGS.englishSubject,
      englishBody:
        cur.englishBody ||
        savedPatch.englishBody ||
        DEFAULT_SETTINGS.englishBody,
      autoNegotiateStage1: false,
      autoNegotiateStage2: false,
      autoNegotiateStage3: false,
      autoDealConfirmation: false,
      requireFollowUpApproval: true,
    };

    settingsRef.current = nextSettings;
    setSettings(nextSettings);
    setDraftLoadStatus('');
    setTemplateRevision((r) => r + 1);
    showToast(
      'Templates refreshed. Future generated emails will use the latest saved templates (existing drafts and sent emails remain unchanged).'
    );
  };

  const handleTestGeminiConnection = async (
    modelOverride?: GeminiModelId,
    silent: boolean = false
  ) => {
    if (geminiTestInFlightRef.current) return;
    const model =
      modelOverride || settingsRef.current.geminiModel || 'gemini-4-hydrogen';
    geminiTestInFlightRef.current = true;
    setGeminiStatus({
      status: 'testing',
      model,
      message: `Verifying live Gemini API connection using ${model}...`,
    });

    try {
      const res = await fetch('/api/gemini/test-connection', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model }),
      });
      const parsed = await tryParseJsonObject<{
        connected?: boolean;
        model?: GeminiModelId;
        message?: string;
        checkedAtPKT?: string;
        error?: string;
        code?: string;
      }>(res);
      const data = parsed.data || {};

      if (!res.ok || !data.connected) {
        const errMessage = parsed.isHtml
          ? buildHtmlResponseError(res.status, 'Gemini connection test').message
          : data.error ||
            (!parsed.data && res.ok
              ? 'Gemini connection endpoint returned an invalid non-JSON response.'
              : `Gemini connection test failed (HTTP ${res.status}).`);
        setGeminiStatus({
          status: 'error',
          model,
          message: errMessage,
          errorCode: parsed.isHtml
            ? 'HTML_RESPONSE_RECEIVED'
            : data.code || `HTTP_${res.status}`,
          checkedAtPKT: formatPKTDateTime(new Date()),
        });
        if (!silent) {
          showToast(errMessage, 'error');
        }
        return;
      }

      setGeminiStatus({
        status: 'connected',
        model: data.model || model,
        message: data.message || `Verified live Gemini connection using ${model}.`,
        checkedAtPKT: data.checkedAtPKT || formatPKTDateTime(new Date()),
      });
      if (!silent) {
        showToast(data.message || `Gemini connected (${data.model || model}).`);
      }
    } catch (err) {
      const errMessage =
        err instanceof Error ? err.message : 'Unable to reach Gemini verification endpoint.';
      setGeminiStatus({
        status: 'error',
        model,
        message: errMessage,
        checkedAtPKT: formatPKTDateTime(new Date()),
      });
      if (!silent) {
        showToast(errMessage, 'error');
      }
    } finally {
      geminiTestInFlightRef.current = false;
    }
  };

  useEffect(() => {
    if (activeTab === 'settings' && geminiStatus.status === 'untested') {
      void handleTestGeminiConnection(
        settingsRef.current.geminiModel || 'gemini-4-hydrogen',
        true
      );
    }
  }, [activeTab, geminiStatus.status]);

  const addLog = async (
    action: ActivityLogEntry['action'],
    domainName: string,
    details: string
  ) => {
    const entry: ActivityLogEntry = {
      id: `log-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      timestampPKT: formatPKTDateTime(new Date()),
      action,
      domainName,
      actor: connectedGmail || authUser?.email || settings.senderName,
      details,
    };
    setActivityLog((prev) => [entry, ...prev]);

    if (accessToken && sheetConfig.spreadsheetId) {
      try {
        await appendActivityLogToSheet(
          accessToken,
          sheetConfig.spreadsheetId,
          sheetConfig.activityLogTabName,
          [entry]
        );
      } catch {
        // Non-blocking sheet append
      }
    }
  };

  const handleSignIn = async (loginHintArg?: unknown) => {
    const targetHint = normalizeLoginHint(loginHintArg);
    setIsLoggingIn(true);
    try {
      const res = await googleSignIn(targetHint);
      const tokenCheck = await verifyWorkspaceToken(res.accessToken);
      if (!tokenCheck.valid || tokenCheck.missingScopes.length > 0) {
        clearAccessToken();
        accessTokenRef.current = null;
        connectedGmailRef.current = null;
        setAccessToken(null);
        setConnectedGmail(null);
        const missingList = tokenCheck.missingLabels.join(', ');
        throw new Error(
          tokenCheck.error ||
            `Missing required Google permissions (${missingList}). Please sign in again and check all permission boxes on Google's consent screen.`
        );
      }

      let resolvedEmail = tokenCheck.email || res.user.email || '';
      try {
        const profile = await getGmailProfile(res.accessToken);
        if (profile.emailAddress) {
          resolvedEmail = profile.emailAddress;
        }
      } catch (profileErr) {
        clearAccessToken();
        accessTokenRef.current = null;
        connectedGmailRef.current = null;
        setAccessToken(null);
        setConnectedGmail(null);
        const detail =
          profileErr instanceof Error ? profileErr.message : String(profileErr);
        throw new Error(
          `Signed in as ${resolvedEmail || targetHint || 'Google user'}, but Gmail access failed (${detail}). Make sure Gmail is active for this account and all Gmail permissions are granted.`
        );
      }

      accessTokenRef.current = res.accessToken;
      connectedGmailRef.current = resolvedEmail || null;
      setAuthUser(res.user);
      setAccessToken(res.accessToken);

      if (resolvedEmail) {
        setConnectedGmail(resolvedEmail);
        if (
          targetHint &&
          resolvedEmail.toLowerCase() !== targetHint.toLowerCase()
        ) {
          showToast(
            `Connected as ${resolvedEmail} instead of ${targetHint}. Select ${targetHint} in the Google account chooser if you want to switch.`
          );
        } else {
          showToast(`Connected Google Workspace as ${resolvedEmail}`);
        }
      } else {
        showToast('Connected Google Workspace.');
      }

      if (sheetConfig.spreadsheetId) {
        try {
          await Promise.all([
            ensureOutreachMasterTab(
              res.accessToken,
              sheetConfig.spreadsheetId,
              sheetConfig.workingTabName || 'Outreach Master'
            ),
            ensureFinalResultsTab(
              res.accessToken,
              sheetConfig.spreadsheetId,
              sheetConfig.finalResultsTabName || 'Final Results'
            ),
          ]);
        } catch {
          // Non-blocking tab check
        }
      }
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Google sign-in failed.',
        'error'
      );
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleSignOut = async () => {
    await logout();
    clearAccessToken();
    accessTokenRef.current = null;
    connectedGmailRef.current = null;
    setAuthUser(null);
    setAccessToken(null);
    setConnectedGmail(null);
    showToast('Signed out of Google Workspace.');
  };

  const handleSheetConnected = async (
    meta: SpreadsheetMetadata,
    workingTab: string,
    sourceTab: string
  ) => {
    const resolvedWorkingTab = (workingTab || 'Outreach Master').trim() || 'Outreach Master';
    const nextCfg: SheetConfig = {
      ...sheetConfigRef.current,
      spreadsheetId: meta.spreadsheetId,
      spreadsheetTitle: meta.title,
      workingTabName: resolvedWorkingTab,
      sourceTabName: sourceTab || resolvedWorkingTab,
      lastSyncStatus: 'syncing',
      lastSyncError: '',
    };
    setSheetConfig(nextCfg);

    if (accessToken) {
      try {
        const finalResultsTab = nextCfg.finalResultsTabName || 'Final Results';
        await Promise.all([
          ensureOutreachMasterTab(accessToken, meta.spreadsheetId, resolvedWorkingTab),
          ensureFinalResultsTab(accessToken, meta.spreadsheetId, finalResultsTab),
        ]);

        const existingMaster = await readMasterRows(
          accessToken,
          meta.spreadsheetId,
          resolvedWorkingTab
        );

        const currentSites = sitesRef.current;
        if (existingMaster.length > 0 || currentSites.length > 0) {
          const {
            mergedSites,
            importedFromSheetCount,
            updatedFromSheetCount,
          } = mergeSheetAndAppSites(currentSites, existingMaster);
          sitesRef.current = mergedSites;
          setSites(mergedSites);

          const syncedAt = await syncMasterRowsToSheet(
            accessToken,
            meta.spreadsheetId,
            resolvedWorkingTab,
            mergedSites
          );
          const finalizedSites = mergedSites.filter(isFinalizedDealSite);
          if (finalizedSites.length > 0) {
            await upsertFinalResultsToSheet(
              accessToken,
              meta.spreadsheetId,
              finalResultsTab,
              finalizedSites
            );
          }

          setSheetConfig((prev) => ({
            ...prev,
            lastSyncedPKT: syncedAt,
            lastSyncStatus: 'synced',
            lastSyncError: '',
          }));
          showToast(
            `Connected "${meta.title}" — ${mergedSites.length} website(s) in sync (${importedFromSheetCount} loaded from sheet, ${updatedFromSheetCount} merged).`
          );
          return;
        }

        setSheetConfig((prev) => ({
          ...prev,
          lastSyncedPKT: formatPKTDateTime(new Date()),
          lastSyncStatus: 'synced',
          lastSyncError: '',
        }));
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Failed to verify or sync Google Sheet tabs.';
        setSheetConfig((prev) => ({
          ...prev,
          lastSyncStatus: 'error',
          lastSyncError: msg,
        }));
        showToast(`Connected "${meta.title}", but sync error occurred: ${msg}`, 'error');
        return;
      }
    }
    showToast(`Connected Google Sheet "${meta.title}".`);
  };

  const handleImportUrls = async (
    rawUrls: Array<string | ImportedSiteInput>,
    sourceLabel: string
  ) => {
    const {
      newSites,
      updatedExistingSites,
      originalRows: newOrig,
      duplicatesCount,
      invalidCount,
    } = deduplicateAndBuildRows(rawUrls, sites, originalRows.length, sourceLabel);

    const updatedSites = [...updatedExistingSites, ...newSites];
    const updatedOrig = [...originalRows, ...newOrig];
    setSites(updatedSites);
    setOriginalRows(updatedOrig);

    if (accessToken && sheetConfig.spreadsheetId) {
      setSheetConfig((prev) => ({
        ...prev,
        lastSyncStatus: 'syncing',
        lastSyncError: '',
      }));
      try {
        await appendOriginalDataRows(
          accessToken,
          sheetConfig.spreadsheetId,
          sheetConfig.originalDataTabName,
          newOrig,
          { onlyIfExists: true }
        );
        const syncedAt = await syncMasterRowsToSheet(
          accessToken,
          sheetConfig.spreadsheetId,
          sheetConfig.workingTabName,
          updatedSites
        );
        setSheetConfig((prev) => ({
          ...prev,
          lastSyncedPKT: syncedAt,
          lastSyncStatus: 'synced',
          lastSyncError: '',
        }));
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Sheet sync failed';
        setSheetConfig((prev) => ({
          ...prev,
          lastSyncStatus: 'error',
          lastSyncError: msg,
        }));
        showToast(`Imported locally, but Sheet sync failed: ${msg}`, 'error');
      }
    }

    await addLog(
      'Import',
      '',
      `Imported ${newSites.length} unique domain(s) from ${sourceLabel} (${duplicatesCount} duplicates, ${invalidCount} invalid flagged).`
    );
    showToast(
      `Added ${newSites.length} unique site(s). Flagged ${duplicatesCount} duplicate(s) and ${invalidCount} invalid URL(s).`
    );
  };

  const syncSitesIfConnected = async (updatedSites: WebsiteRow[]) => {
    const token = accessTokenRef.current;
    const cfg = sheetConfigRef.current;
    if (!token || !cfg.spreadsheetId) return;
    setSheetConfig((prev) => ({
      ...prev,
      lastSyncStatus: 'syncing',
      lastSyncError: '',
    }));
    try {
      const workingTab = cfg.workingTabName || 'Outreach Master';
      const finalResultsTab = cfg.finalResultsTabName || 'Final Results';
      const syncedAt = await syncMasterRowsToSheet(
        token,
        cfg.spreadsheetId,
        workingTab,
        updatedSites
      );
      const finalizedSites = updatedSites.filter(isFinalizedDealSite);
      if (finalizedSites.length > 0) {
        await upsertFinalResultsToSheet(
          token,
          cfg.spreadsheetId,
          finalResultsTab,
          finalizedSites
        );
      }
      setSheetConfig((prev) => ({
        ...prev,
        lastSyncedPKT: syncedAt,
        lastSyncStatus: 'synced',
        lastSyncError: '',
      }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google Sheet sync error';
      setSheetConfig((prev) => ({
        ...prev,
        lastSyncStatus: 'error',
        lastSyncError: msg,
      }));
      showToast(`Google Sheet sync warning: ${msg}`, 'error');
    }
  };

  const handleManualSyncToSheet = () => {
    if (!accessToken || !sheetConfig.spreadsheetId) {
      setImportOpen(true);
      return;
    }
    const workingTab = sheetConfig.workingTabName || 'Outreach Master';
    const finalResultsTab = sheetConfig.finalResultsTabName || 'Final Results';
    const finalizedCount = sites.filter(isFinalizedDealSite).length;
    setConfirmState({
      open: true,
      title: 'Two-Way Sync with Google Sheet?',
      description: `This will merge updates from "${workingTab}", update ${sites.length} website(s) in "${workingTab}", and save ${finalizedCount} finalized deal(s) to "${finalResultsTab}" inside "${sheetConfig.spreadsheetTitle}". Historical spreadsheet records are NEVER deleted automatically.`,
      confirmLabel: 'Sync Now',
      tone: 'primary',
      onConfirm: async () => {
        setConfirmState((s) => ({ ...s, open: false }));
        setSyncingSheet(true);
        setSheetConfig((prev) => ({
          ...prev,
          lastSyncStatus: 'syncing',
          lastSyncError: '',
        }));
        try {
          await Promise.all([
            ensureOutreachMasterTab(accessToken, sheetConfig.spreadsheetId, workingTab),
            ensureFinalResultsTab(accessToken, sheetConfig.spreadsheetId, finalResultsTab),
          ]);
          const sheetRows = await readMasterRows(
            accessToken,
            sheetConfig.spreadsheetId,
            workingTab
          );
          const {
            mergedSites,
            importedFromSheetCount,
            updatedFromSheetCount,
          } = mergeSheetAndAppSites(sitesRef.current, sheetRows);

          sitesRef.current = mergedSites;
          setSites(mergedSites);

          const syncedAt = await syncMasterRowsToSheet(
            accessToken,
            sheetConfig.spreadsheetId,
            workingTab,
            mergedSites
          );
          const finalRes = await upsertFinalResultsToSheet(
            accessToken,
            sheetConfig.spreadsheetId,
            finalResultsTab,
            mergedSites
          );
          setSheetConfig((prev) => ({
            ...prev,
            lastSyncedPKT: syncedAt,
            lastSyncStatus: 'synced',
            lastSyncError: '',
          }));
          await addLog(
            'Sheet Sync',
            '',
            `Two-way sync on "${workingTab}": ${mergedSites.length} total (${importedFromSheetCount} new from sheet, ${updatedFromSheetCount} merged); "${finalResultsTab}": ${finalRes.appendedCount} added, ${finalRes.updatedCount} updated.`
          );
          showToast(
            `Two-way sync complete: ${mergedSites.length} Master row(s), ${finalRes.appendedCount + finalRes.updatedCount} Final Results saved.`
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Sheet sync failed.';
          setSheetConfig((prev) => ({
            ...prev,
            lastSyncStatus: 'error',
            lastSyncError: msg,
          }));
          showToast(msg, 'error');
        } finally {
          setSyncingSheet(false);
        }
      },
    });
  };

  const handleSaveFinalResultsToSheet = () => {
    if (!accessToken || !sheetConfig.spreadsheetId) {
      setImportOpen(true);
      return;
    }
    const finalResultsTab = sheetConfig.finalResultsTabName || 'Final Results';
    const finalizedSites = sites.filter(isFinalizedDealSite);
    if (finalizedSites.length === 0) {
      showToast(
        'No confirmed/finalized deals yet. Final Results only stores publishers whose deals are confirmed.',
        'error'
      );
      return;
    }
    setConfirmState({
      open: true,
      title: `Save ${finalizedSites.length} Finalized Deal(s) to "${finalResultsTab}"?`,
      description: `This will add new confirmed publishers and update existing deals in "${finalResultsTab}" inside "${sheetConfig.spreadsheetTitle}" (Website URL, Domain Name, Country, DA, PA, Traffic, Final Price, Quoted Price, Category). Non-finalized sites are excluded and historical rows are preserved.`,
      confirmLabel: 'Save Final Results',
      tone: 'primary',
      onConfirm: async () => {
        setConfirmState((s) => ({ ...s, open: false }));
        setSavingFinalResults(true);
        setSheetConfig((prev) => ({
          ...prev,
          lastSyncStatus: 'syncing',
          lastSyncError: '',
        }));
        try {
          const res = await upsertFinalResultsToSheet(
            accessToken,
            sheetConfig.spreadsheetId,
            finalResultsTab,
            finalizedSites
          );
          setSheetConfig((prev) => ({
            ...prev,
            lastSyncedPKT: formatPKTDateTime(new Date()),
            lastSyncStatus: 'synced',
            lastSyncError: '',
          }));
          await addLog(
            'Final Results Saved',
            '',
            `Saved finalized deals to "${finalResultsTab}": ${res.appendedCount} added, ${res.updatedCount} updated (duplicates prevented).`
          );
          showToast(
            `Saved to "${finalResultsTab}" (${res.appendedCount} added, ${res.updatedCount} updated).`
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Failed to save Final Results.';
          setSheetConfig((prev) => ({
            ...prev,
            lastSyncStatus: 'error',
            lastSyncError: msg,
          }));
          showToast(msg, 'error');
        } finally {
          setSavingFinalResults(false);
        }
      },
    });
  };

  const handleClearWorkspace = () => {
    const finalResultsTab = sheetConfig.finalResultsTabName || 'Final Results';
    setConfirmState({
      open: true,
      title: 'Clear All Task Outcomes?',
      description: `This will clear all imported websites, research results, email drafts, replies, and activity logs in OutreachDesk so you are ready for a new task. Your Google account, templates, and all saved data in the "${finalResultsTab}" Google Sheet tab remain preserved.`,
      details: [
        `${sites.length} website row(s)`,
        `${originalRows.length} original import record(s)`,
        `${drafts.length} email draft(s) and ${replies.length} reply record(s)`,
        `"${finalResultsTab}" sheet data will NOT be removed`,
      ],
      confirmLabel: 'Clear All Outcomes',
      tone: 'danger',
      onConfirm: () => {
        stopResearchRef.current = true;
        setIsResearching(false);
        setHasCompletedInitialResearch(false);
        setResearchProgress({ current: 0, total: 0, currentDomain: '' });
        setSites([]);
        setOriginalRows([]);
        setDrafts([]);
        setReplies([]);
        setActivityLog([]);
        setSheetConfig((prev) => ({
          ...prev,
          lastSyncedPKT: '',
          lastSyncStatus: 'idle',
          lastSyncError: '',
        }));
        setSettings((prev) => ({
          ...prev,
          outreachPaused: false,
          pauseReason: '',
        }));
        setConfirmState((s) => ({ ...s, open: false }));
        showToast(
          `All task outcomes cleared. "${finalResultsTab}" sheet data remains preserved.`
        );
      },
    });
  };

  const researchOneSite = async (
    site: WebsiteRow,
    allSites: WebsiteRow[],
    tokenForServer?: string | null
  ): Promise<WebsiteRow> => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (tokenForServer) {
      headers.Authorization = `Bearer ${tokenForServer}`;
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 65000);
    let res: Response;
    try {
      res = await fetch('/api/research/site', {
        method: 'POST',
        headers,
        signal: controller.signal,
        body: JSON.stringify({
          url: site.websiteUrl,
          model: settingsRef.current.geminiModel || 'gemini-4-hydrogen',
        }),
      });
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        const timeoutErr = new Error(
          `Research timed out for ${site.domainName}. Click Again Research to retry.`
        ) as Error & { status?: number };
        timeoutErr.status = 504;
        throw timeoutErr;
      }
      throw err;
    } finally {
      clearTimeout(timeoutId);
    }

    const data = await parseJsonResponse<{
      websiteUrl: string;
      domainName: string;
      siteName?: string;
      country: string;
      category: string;
      categories?: string[];
      contactEmail?: string;
      secondaryEmails?: string;
      fitScore?: FitScore;
      qualityAnalysis?: string;
      researchStatus: WebsiteRow['researchStatus'];
      remarks: string;
      researchedAtPKT: string;
      aiOverview?: string;
      categorySource?: WebsiteRow['categorySource'];
      searchQueries?: string[];
      groundingSources?: Array<{ title: string; uri: string }>;
    }>(res, `Research for ${site.domainName}`);

    const candidateDomain = (data.domainName || site.domainName).trim().toLowerCase();
    const collidesWithOtherRow = allSites.some(
      (other) =>
        other.id !== site.id && other.domainName.toLowerCase() === candidateDomain
    );
    const resolvedDomain = collidesWithOtherRow
      ? site.domainName
      : data.domainName || site.domainName;

    const detectedCategories = parseCategories(
      data.categories && data.categories.length > 0
        ? data.categories
        : data.category,
      { canonicalOnly: true }
    );
    const existingCategories = getSiteCategories(site);
    // Merge newly detected niches with previously verified categories so verified tags are never wiped
    const finalCategories =
      detectedCategories.length > 0
        ? mergeCategories(existingCategories, detectedCategories, { canonicalOnly: false })
        : existingCategories;

    const resolvedCountry = normalizeCountryName(data.country);
    const finalCountry =
      resolvedCountry !== 'Unknown'
        ? resolvedCountry
        : site.country && site.country !== 'Unknown'
          ? site.country
          : 'Unknown';

    const mergedEmails = mergeResearchedEmails(
      site,
      data.contactEmail,
      data.secondaryEmails
    );

    return {
      ...site,
      websiteUrl: data.websiteUrl || site.websiteUrl,
      domainName: resolvedDomain,
      siteName: data.siteName !== undefined ? data.siteName : site.siteName,
      country: finalCountry,
      language: 'en',
      categories: finalCategories,
      category: formatCategoriesString(finalCategories),
      contactEmail: mergedEmails.contactEmail,
      secondaryEmails: mergedEmails.secondaryEmails,
      emailStatus: mergedEmails.emailStatus,
      fitScore:
        data.fitScore && data.fitScore !== 'Unscored'
          ? data.fitScore
          : site.fitScore,
      qualityAnalysis: data.qualityAnalysis || site.qualityAnalysis,
      researchStatus: data.researchStatus,
      remarks: data.remarks,
      researchedAtPKT: data.researchedAtPKT,
      aiOverview: data.aiOverview || site.aiOverview,
      categorySource: data.categorySource || site.categorySource,
      searchQueries: data.searchQueries || site.searchQueries,
      groundingSources: data.groundingSources || [],
    };
  };

  const mergeResearchedEmails = (
    site: WebsiteRow,
    researchedPrimary?: string,
    researchedSecondary?: string
  ): {
    contactEmail: string;
    secondaryEmails: string;
    emailStatus: WebsiteRow['emailStatus'];
  } => {
    const existingPrimaryValid = isValidOutreachEmail(site.contactEmail).valid;
    const researchedPrimaryValid = isValidOutreachEmail(researchedPrimary || '').valid;

    const finalContactEmail = existingPrimaryValid
      ? site.contactEmail
      : researchedPrimaryValid
        ? (researchedPrimary || '').trim().toLowerCase()
        : site.contactEmail || 'Not Found';

    const secondaryPool = [
      ...(site.secondaryEmails || '').split(/[,;\s]+/),
      ...(researchedSecondary || '').split(/[,;\s]+/),
      ...(existingPrimaryValid && researchedPrimaryValid ? [researchedPrimary || ''] : []),
    ]
      .map((e) => e.trim().toLowerCase())
      .filter(
        (e) =>
          Boolean(e) &&
          e !== finalContactEmail.toLowerCase() &&
          isValidOutreachEmail(e).valid
      );
    const finalSecondaryEmails = Array.from(new Set(secondaryPool)).join(', ');

    let nextEmailStatus = site.emailStatus;
    if (
      isValidOutreachEmail(finalContactEmail).valid &&
      (site.emailStatus === 'Skipped — No Email' ||
        site.emailStatus === 'Skipped — Invalid Email')
    ) {
      nextEmailStatus = 'Not Started';
    }

    return {
      contactEmail: finalContactEmail,
      secondaryEmails: finalSecondaryEmails,
      emailStatus: nextEmailStatus,
    };
  };

  const detectCategoriesAiOverviewOneSite = async (
    site: WebsiteRow,
    allSites: WebsiteRow[]
  ): Promise<{ updatedSite: WebsiteRow; newCategories: string[] }> => {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 65000);
    const existingCategories = getSiteCategories(site);
    let res: Response;
    try {
      res = await fetch('/api/research/ai-overview-categories', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          url: site.websiteUrl,
          existingCategories,
          model: settingsRef.current.geminiModel || 'gemini-4-hydrogen',
        }),
      });
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        const timeoutErr = new Error(
          `Google AI Overview category lookup timed out for ${site.domainName}.`
        ) as Error & { status?: number };
        timeoutErr.status = 504;
        throw timeoutErr;
      }
      throw err;
    } finally {
      clearTimeout(timeoutId);
    }

    const data = await parseJsonResponse<{
      websiteUrl: string;
      domainName: string;
      siteName?: string;
      country: string;
      category: string;
      categories?: string[];
      newCategories?: string[];
      contactEmail?: string;
      secondaryEmails?: string;
      fitScore?: FitScore;
      qualityAnalysis?: string;
      aiOverview?: string;
      categorySource?: WebsiteRow['categorySource'];
      searchQueries?: string[];
      groundingSources?: Array<{ title: string; uri: string }>;
      remarks: string;
      researchedAtPKT: string;
    }>(res, `Category detection for ${site.domainName}`);

    const candidateDomain = (data.domainName || site.domainName).trim().toLowerCase();
    const collidesWithOtherRow = allSites.some(
      (other) =>
        other.id !== site.id && other.domainName.toLowerCase() === candidateDomain
    );
    const resolvedDomain = collidesWithOtherRow
      ? site.domainName
      : data.domainName || site.domainName;

    const returnedCategories = parseCategories(
      data.categories && data.categories.length > 0 ? data.categories : data.category,
      { canonicalOnly: false }
    );
    const mergedCategories =
      returnedCategories.length > 0
        ? mergeCategories(existingCategories, returnedCategories, { canonicalOnly: false })
        : existingCategories;

    const existingLower = new Set(existingCategories.map((c) => c.toLowerCase()));
    const newCategories = mergedCategories.filter(
      (c) => !existingLower.has(c.toLowerCase())
    );

    const resolvedCountry = normalizeCountryName(data.country);
    const finalCountry =
      site.country && site.country !== 'Unknown'
        ? site.country
        : resolvedCountry !== 'Unknown'
          ? resolvedCountry
          : 'Unknown';

    const nextResearchStatus =
      isResearchCompleted(site.researchStatus) ||
      mergedCategories.length > 0 ||
      finalCountry !== 'Unknown'
        ? ('Completed' as const)
        : site.researchStatus;

    const mergedEmails = mergeResearchedEmails(
      site,
      data.contactEmail,
      data.secondaryEmails
    );

    const updatedSite: WebsiteRow = {
      ...site,
      websiteUrl: data.websiteUrl || site.websiteUrl,
      domainName: resolvedDomain,
      siteName: data.siteName || site.siteName,
      country: finalCountry,
      categories: mergedCategories,
      category: formatCategoriesString(mergedCategories),
      contactEmail: mergedEmails.contactEmail,
      secondaryEmails: mergedEmails.secondaryEmails,
      emailStatus: mergedEmails.emailStatus,
      fitScore:
        data.fitScore && data.fitScore !== 'Unscored'
          ? data.fitScore
          : site.fitScore,
      qualityAnalysis: data.qualityAnalysis || site.qualityAnalysis,
      researchStatus: nextResearchStatus,
      remarks: data.remarks || site.remarks,
      researchedAtPKT: data.researchedAtPKT || site.researchedAtPKT,
      aiOverview: data.aiOverview || site.aiOverview,
      categorySource: data.categorySource || site.categorySource,
      searchQueries:
        data.searchQueries && data.searchQueries.length > 0
          ? data.searchQueries
          : site.searchQueries,
      groundingSources:
        data.groundingSources && data.groundingSources.length > 0
          ? data.groundingSources
          : site.groundingSources || [],
    };

    return { updatedSite, newCategories };
  };

  const handleResearchSingle = async (site: WebsiteRow) => {
    setIsResearching(true);
    setResearchProgress({ current: 1, total: 1, currentDomain: site.domainName });

    const inProgressSites = sitesRef.current.map((s) =>
      s.id === site.id ? { ...s, researchStatus: 'In Progress' as const } : s
    );
    sitesRef.current = inProgressSites;
    setSites(inProgressSites);

    try {
      const updated = await researchOneSite(site, inProgressSites, accessToken);
      const nextSites = sitesRef.current.map((s) => (s.id === site.id ? updated : s));
      sitesRef.current = nextSites;
      setSites(nextSites);
      await syncSitesIfConnected(nextSites);
      await addLog(
        'Research',
        updated.domainName,
        `Status: ${updated.researchStatus} · Country: ${updated.country} · Category: ${updated.category} · Email: ${updated.contactEmail}`
      );
      showToast(
        `Researched ${updated.domainName}: ${updated.country} · ${updated.category} · Email: ${updated.contactEmail}`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Research failed.';
      const nextSites = sitesRef.current.map((s) =>
        s.id === site.id
          ? {
              ...s,
              researchStatus: 'Failed' as const,
              remarks: msg,
            }
          : s
      );
      sitesRef.current = nextSites;
      setSites(nextSites);
      await syncSitesIfConnected(nextSites);
      showToast(msg, 'error');
    } finally {
      setIsResearching(false);
    }
  };

  const handleRunResearchAll = async () => {
    const actionableSites = sites.filter((s) => isIncompleteResearch(s));
    if (actionableSites.length === 0) {
      showToast('All websites have already been researched with verified Country and Category.');
      return;
    }

    const daily = getDailyStatsPKT(sites, activityLog);
    const remainingToday = Math.max(
      0,
      settings.dailyResearchLimit - daily.researchedToday
    );
    if (remainingToday === 0) {
      showToast(
        `Daily research cap (${settings.dailyResearchLimit} sites/PKT day) reached.`,
        'error'
      );
      return;
    }

    const queue = actionableSites.slice(0, remainingToday);
    const isAgainRun = hasCompletedInitialResearch;

    setActiveTab('research');
    setIsResearching(true);
    stopResearchRef.current = false;
    setResearchProgress({
      current: 0,
      total: queue.length,
      currentDomain: queue[0]?.domainName || '',
    });

    let workingSites = [...sites];
    let processedCount = 0;
    let quotaPausedMessage = '';

    try {
      for (let i = 0; i < queue.length; i++) {
        if (stopResearchRef.current) break;

        if (i > 0) {
          await new Promise((resolve) => setTimeout(resolve, 1500));
          if (stopResearchRef.current) break;
        }

        const target = queue[i];
        setResearchProgress({
          current: i + 1,
          total: queue.length,
          currentDomain: target.domainName,
        });

        workingSites = workingSites.map((s) =>
          s.id === target.id ? { ...s, researchStatus: 'In Progress' as const } : s
        );
        sitesRef.current = workingSites;
        setSites(workingSites);

        try {
          const updated = await researchOneSite(target, workingSites, accessToken);
          workingSites = workingSites.map((s) => (s.id === target.id ? updated : s));
          sitesRef.current = workingSites;
          setSites(workingSites);
          processedCount++;
          await syncSitesIfConnected(workingSites);
          await addLog(
            'Research',
            updated.domainName,
            `Status: ${updated.researchStatus} · Country: ${updated.country} · Category: ${updated.category} · Email: ${updated.contactEmail}`
          );
        } catch (err) {
          const typedErr = err as Error & { status?: number; code?: string };
          const msg = typedErr?.message || 'Research error';
          const isApiKeyFailure =
            typedErr?.code === 'API_KEY_INVALID' ||
            typedErr?.code === 'PERMISSION_DENIED' ||
            msg.toLowerCase().includes('api key not valid') ||
            msg.toLowerCase().includes('gemini_api_key');
          const isSearchOnlyBlockedSite =
            typedErr?.code === 'SEARCH_QUOTA_BLOCKED_SITE';
          const isTotalRateLimit =
            !isSearchOnlyBlockedSite &&
            (typedErr?.status === 429 ||
              typedErr?.code === 'RESOURCE_EXHAUSTED' ||
              msg.includes('429') ||
              msg.toLowerCase().includes('quota'));

          const shouldPauseBatch = isApiKeyFailure || isTotalRateLimit;

          workingSites = workingSites.map((s) =>
            s.id === target.id
              ? {
                  ...s,
                  researchStatus: shouldPauseBatch
                    ? ('Pending' as const)
                    : ('Failed' as const),
                  remarks: msg,
                }
              : s
          );
          sitesRef.current = workingSites;
          setSites(workingSites);
          await syncSitesIfConnected(workingSites);
          await addLog(
            'Research',
            target.domainName,
            `Status: ${isApiKeyFailure ? 'Paused (API Key)' : isTotalRateLimit ? 'Paused (Quota)' : 'Failed'} · ${msg}`
          );

          if (shouldPauseBatch) {
            quotaPausedMessage = msg;
            break;
          }
          processedCount++;
        }
      }
    } finally {
      setHasCompletedInitialResearch(true);
      setIsResearching(false);
    }

    if (quotaPausedMessage) {
      showToast(quotaPausedMessage, 'error');
      return;
    }

    const remainingUnresearched = workingSites.filter((s) =>
      isIncompleteResearch(s)
    ).length;

    if (remainingUnresearched > 0) {
      showToast(
        `${isAgainRun ? 'Again Research' : 'Research All'} finished (${processedCount} processed). ${remainingUnresearched} website(s) still pending, failed, or incomplete — use "Again Research" to retry.`
      );
    } else {
      showToast(
        `${isAgainRun ? 'Again Research' : 'Research All'} finished! All ${workingSites.length} website(s) are completed.`
      );
    }
  };

  const formatCategorySourceLabel = (
    source?: WebsiteRow['categorySource']
  ): string => {
    if (source === 'google-ai-overview') return 'Google AI Overview';
    if (source === 'url-context') return 'URL Context';
    return 'Direct Inspection';
  };

  const handleDetectAiOverviewCategoriesSingle = async (
    site: WebsiteRow
  ): Promise<WebsiteRow | null> => {
    setIsResearching(true);
    setResearchProgress({ current: 1, total: 1, currentDomain: site.domainName });

    try {
      const { updatedSite, newCategories } = await detectCategoriesAiOverviewOneSite(
        site,
        sitesRef.current
      );
      const nextSites = sitesRef.current.map((s) =>
        s.id === site.id ? updatedSite : s
      );
      sitesRef.current = nextSites;
      setSites(nextSites);
      await syncSitesIfConnected(nextSites);

      const sourceLabel = formatCategorySourceLabel(updatedSite.categorySource);
      await addLog(
        'Research',
        updatedSite.domainName,
        `${sourceLabel} categories: ${updatedSite.category}${
          newCategories.length > 0 ? ` (+${newCategories.join(', ')})` : ''
        }`
      );
      showToast(
        newCategories.length > 0
          ? `${updatedSite.domainName}: added ${newCategories.join(', ')} via ${sourceLabel}.`
          : `${updatedSite.domainName}: verified categories (${updatedSite.category}) via ${sourceLabel}.`
      );
      return updatedSite;
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'AI Overview category detection failed.';
      showToast(msg, 'error');
      return null;
    } finally {
      setIsResearching(false);
    }
  };

  const handleRunAiOverviewCategoriesAll = async () => {
    if (sites.length === 0) {
      showToast('Import websites first before detecting categories.', 'error');
      return;
    }

    const needingOverview = sites.filter(
      (s) =>
        getSiteCategories(s).length === 0 || s.categorySource !== 'google-ai-overview'
    );
    const targetList = needingOverview.length > 0 ? needingOverview : sites;

    const daily = getDailyStatsPKT(sites, activityLog);
    const remainingToday = Math.max(
      0,
      settings.dailyResearchLimit - daily.researchedToday
    );
    if (remainingToday === 0) {
      showToast(
        `Daily research cap (${settings.dailyResearchLimit} sites/PKT day) reached.`,
        'error'
      );
      return;
    }

    const queue = targetList.slice(0, remainingToday);
    setActiveTab('research');
    setIsResearching(true);
    stopResearchRef.current = false;
    setResearchProgress({
      current: 0,
      total: queue.length,
      currentDomain: queue[0]?.domainName || '',
    });

    let workingSites = [...sites];
    let processedCount = 0;
    let totalNewCategories = 0;
    let aiOverviewHits = 0;
    let quotaPausedMessage = '';

    try {
      for (let i = 0; i < queue.length; i++) {
        if (stopResearchRef.current) break;
        if (i > 0) {
          await new Promise((resolve) => setTimeout(resolve, 1500));
          if (stopResearchRef.current) break;
        }

        const target = queue[i];
        setResearchProgress({
          current: i + 1,
          total: queue.length,
          currentDomain: target.domainName,
        });

        try {
          const { updatedSite, newCategories } = await detectCategoriesAiOverviewOneSite(
            target,
            workingSites
          );
          workingSites = workingSites.map((s) =>
            s.id === target.id ? updatedSite : s
          );
          sitesRef.current = workingSites;
          setSites(workingSites);
          processedCount++;
          totalNewCategories += newCategories.length;
          if (updatedSite.categorySource === 'google-ai-overview') {
            aiOverviewHits++;
          }
          await syncSitesIfConnected(workingSites);
          await addLog(
            'Research',
            updatedSite.domainName,
            `${formatCategorySourceLabel(updatedSite.categorySource)} categories: ${updatedSite.category}${
              newCategories.length > 0 ? ` (+${newCategories.join(', ')})` : ''
            }`
          );
        } catch (err) {
          const typedErr = err as Error & { status?: number; code?: string };
          const msg = typedErr?.message || 'AI Overview category error';
          const isApiKeyFailure =
            typedErr?.code === 'API_KEY_INVALID' ||
            typedErr?.code === 'PERMISSION_DENIED' ||
            msg.toLowerCase().includes('api key not valid') ||
            msg.toLowerCase().includes('gemini_api_key');
          const isSearchOnlyBlockedSite =
            typedErr?.code === 'SEARCH_QUOTA_BLOCKED_SITE';
          const isTotalRateLimit =
            !isSearchOnlyBlockedSite &&
            (typedErr?.status === 429 ||
              typedErr?.code === 'RESOURCE_EXHAUSTED' ||
              msg.includes('429') ||
              msg.toLowerCase().includes('quota'));
          const shouldPauseBatch = isApiKeyFailure || isTotalRateLimit;

          await addLog(
            'Research',
            target.domainName,
            `AI Overview Category Detection ${
              isApiKeyFailure
                ? 'Paused (API Key)'
                : isTotalRateLimit
                  ? 'Paused (Quota)'
                  : 'Failed'
            } · ${msg}`
          );

          if (shouldPauseBatch) {
            quotaPausedMessage = msg;
            break;
          }
          processedCount++;
        }
      }
    } finally {
      setIsResearching(false);
    }

    if (quotaPausedMessage) {
      showToast(quotaPausedMessage, 'error');
      return;
    }

    showToast(
      `AI Overview category scan completed (${processedCount} site(s), ${totalNewCategories} new categories added${
        aiOverviewHits > 0 ? `, ${aiOverviewHits} via Google AI Overview` : ''
      }).`
    );
  };

  const handleRunFindMissingEmailsAll = async () => {
    const missingEmailSites = sites.filter(
      (s) => !isValidOutreachEmail(s.contactEmail).valid
    );
    if (missingEmailSites.length === 0) {
      showToast('All websites already have a valid contact email.');
      return;
    }

    const daily = getDailyStatsPKT(sites, activityLog);
    const remainingToday = Math.max(
      0,
      settings.dailyResearchLimit - daily.researchedToday
    );
    if (remainingToday === 0) {
      showToast(
        `Daily research cap (${settings.dailyResearchLimit} sites/PKT day) reached.`,
        'error'
      );
      return;
    }

    const queue = missingEmailSites.slice(0, remainingToday);
    setActiveTab('research');
    setIsResearching(true);
    stopResearchRef.current = false;
    setResearchProgress({
      current: 0,
      total: queue.length,
      currentDomain: queue[0]?.domainName || '',
    });

    let workingSites = [...sites];
    let processedCount = 0;
    let foundEmailCount = 0;
    let quotaPausedMessage = '';

    try {
      for (let i = 0; i < queue.length; i++) {
        if (stopResearchRef.current) break;
        if (i > 0) {
          await new Promise((resolve) => setTimeout(resolve, 1500));
          if (stopResearchRef.current) break;
        }

        const target = queue[i];
        setResearchProgress({
          current: i + 1,
          total: queue.length,
          currentDomain: target.domainName,
        });

        try {
          const updated = await researchOneSite(target, workingSites, accessToken);
          workingSites = workingSites.map((s) => (s.id === target.id ? updated : s));
          sitesRef.current = workingSites;
          setSites(workingSites);
          processedCount++;
          if (isValidOutreachEmail(updated.contactEmail).valid) {
            foundEmailCount++;
          }
          await syncSitesIfConnected(workingSites);
          await addLog(
            'Research',
            updated.domainName,
            `Email lookup: ${updated.contactEmail}${
              updated.secondaryEmails ? ` (+ ${updated.secondaryEmails})` : ''
            }`
          );
        } catch (err) {
          const typedErr = err as Error & { status?: number; code?: string };
          const msg = typedErr?.message || 'Email lookup error';
          const isApiKeyFailure =
            typedErr?.code === 'API_KEY_INVALID' ||
            typedErr?.code === 'PERMISSION_DENIED' ||
            msg.toLowerCase().includes('api key not valid') ||
            msg.toLowerCase().includes('gemini_api_key');
          const isSearchOnlyBlockedSite =
            typedErr?.code === 'SEARCH_QUOTA_BLOCKED_SITE';
          const isTotalRateLimit =
            !isSearchOnlyBlockedSite &&
            (typedErr?.status === 429 ||
              typedErr?.code === 'RESOURCE_EXHAUSTED' ||
              msg.includes('429') ||
              msg.toLowerCase().includes('quota'));
          const shouldPauseBatch = isApiKeyFailure || isTotalRateLimit;

          await addLog(
            'Research',
            target.domainName,
            `Contact Email Lookup ${
              isApiKeyFailure
                ? 'Paused (API Key)'
                : isTotalRateLimit
                  ? 'Paused (Quota)'
                  : 'Failed'
            } · ${msg}`
          );

          if (shouldPauseBatch) {
            quotaPausedMessage = msg;
            break;
          }
          processedCount++;
        }
      }
    } finally {
      setIsResearching(false);
    }

    if (quotaPausedMessage) {
      showToast(quotaPausedMessage, 'error');
      return;
    }

    showToast(
      `Contact email search finished (${processedCount} checked, ${foundEmailCount} email(s) found).`
    );
  };

  const handleUpdateSite = async (siteId: string, patch: Partial<WebsiteRow>) => {
    const normalizedPatch: Partial<WebsiteRow> =
      patch.country !== undefined
        ? { ...patch, country: normalizeCountryName(patch.country) }
        : { ...patch };

    if (patch.categories !== undefined || patch.category !== undefined) {
      const nextCats = parseCategories(
        patch.categories !== undefined ? patch.categories : patch.category,
        { canonicalOnly: false }
      );
      normalizedPatch.categories = nextCats;
      normalizedPatch.category = formatCategoriesString(nextCats);
    }

    const nextSites = sites.map((s) => {
      if (s.id !== siteId) return s;
      const updated = { ...s, ...normalizedPatch };
      if (
        patch.contactEmail !== undefined &&
        isValidOutreachEmail(patch.contactEmail).valid
      ) {
        if (
          updated.emailStatus === 'Skipped — No Email' ||
          updated.emailStatus === 'Skipped — Invalid Email' ||
          updated.emailStatus === 'Failed'
        ) {
          updated.emailStatus = 'Not Started';
        }
        if (updated.researchStatus === 'Needs Manual Research') {
          updated.researchStatus = 'Completed';
        }
      }
      if (patch.quotedPrice !== undefined) {
        const curPricing = settingsRef.current;
        const stage1 = calculateStage1Offer(patch.quotedPrice, curPricing);
        const stage2 = calculateStage2Offer(patch.quotedPrice, curPricing);
        if (
          !updated.negotiationSentAtPKT &&
          !updated.finalPrice &&
          (!updated.negotiationStage ||
            updated.negotiationStage === 'None' ||
            updated.negotiationStage === 'Stage 1 — Initial Offer Queued')
        ) {
          updated.negotiationOffer = stage1.valid ? stage1.formattedOffer : '';
        }
        if (
          !updated.negotiationStage2SentAtPKT &&
          !updated.finalPrice &&
          (!updated.negotiationStage ||
            updated.negotiationStage === 'None' ||
            updated.negotiationStage === 'Stage 1 — Initial Offer Queued' ||
            updated.negotiationStage === 'Stage 1 — Offer Sent' ||
            updated.negotiationStage === 'Stage 1 — Offer Sent (20%)' ||
            updated.negotiationStage === 'Stage 1 — Initial Offer Sent (20%)' ||
            updated.negotiationStage === 'Stage 1 — Response Received' ||
            updated.negotiationStage === 'Awaiting Publisher Response' ||
            updated.negotiationStage === 'Stage 2 — Second Offer Queued')
        ) {
          updated.negotiationStage2Offer = stage2.valid ? stage2.formattedOffer : '';
        }
      }
      return updated;
    });
    setSites(nextSites);
    await syncSitesIfConnected(nextSites);
    showToast('Updated website record.');
  };

  const handleDeleteSite = (site: WebsiteRow) => {
    const linkedDraftCount = drafts.filter((d) => d.siteId === site.id).length;
    const linkedReplyCount = replies.filter((r) => r.siteId === site.id).length;
    const cfg = sheetConfigRef.current;
    const hasSheetConfigured = Boolean(cfg.spreadsheetId);
    const sheetTitle =
      cfg.spreadsheetTitle || cfg.workingTabName || 'Google Sheet';

    const details = [
      `Domain: ${site.domainName}`,
      `URL: ${site.websiteUrl}`,
      `Email Status: ${site.emailStatus}`,
    ];
    if (linkedDraftCount > 0 || linkedReplyCount > 0) {
      details.push(
        `${linkedDraftCount} linked draft(s) and ${linkedReplyCount} linked reply record(s) for this site will also be removed`
      );
    }
    details.push(
      'Historical Google Sheet records are preserved automatically unless you check the option below'
    );

    setConfirmState({
      open: true,
      title: `Remove ${site.domainName} from Outreach Desk?`,
      description: `This removes "${site.domainName}" from the web application. Historical records in your Google Sheet remain untouched unless explicitly requested.`,
      details,
      confirmLabel: 'Remove Website',
      tone: 'danger',
      checkboxLabel: hasSheetConfigured
        ? `Also delete matching row for ${site.domainName} from connected Google Sheet ("${sheetTitle}")`
        : undefined,
      checkboxDefaultChecked: false,
      onConfirm: async (alsoDeleteFromSheet?: boolean) => {
        setConfirmState((s) => ({ ...s, open: false }));
        setSites((prev) => {
          const remaining = prev.filter((s) => s.id !== site.id);
          const isArchived = (row: WebsiteRow) =>
            row.negotiationStage === 'Spreadsheet Archived' ||
            Boolean(row.spreadsheetVerifiedAtPKT);
          const activeCount = remaining.filter((row) => !isArchived(row)).length;
          let activeSeq = 1;
          let archivedSeq = activeCount + 1;
          return remaining.map((row) => ({
            ...row,
            no: isArchived(row) ? archivedSeq++ : activeSeq++,
          }));
        });
        setDrafts((prev) => prev.filter((d) => d.siteId !== site.id));
        setReplies((prev) => prev.filter((r) => r.siteId !== site.id));

        const token = accessTokenRef.current;
        const latestCfg = sheetConfigRef.current;

        if (alsoDeleteFromSheet && latestCfg.spreadsheetId) {
          if (!token) {
            void addLog(
              'Site Deleted',
              site.domainName,
              `Removed ${site.domainName} from Outreach Desk; Google Sheet row left untouched because Google session is not signed in.`
            );
            showToast(
              `Removed ${site.domainName} locally. Sign in with Google before deleting rows from your spreadsheet.`,
              'error'
            );
            return;
          }
          try {
            const sheetRes = await deleteSitesFromSpreadsheet(
              token,
              latestCfg.spreadsheetId,
              latestCfg,
              [{ domainName: site.domainName, websiteUrl: site.websiteUrl }]
            );
            setSheetConfig((prev) => ({
              ...prev,
              lastSyncedPKT: formatPKTDateTime(new Date()),
              lastSyncStatus: 'synced',
              lastSyncError: '',
            }));
            const sheetSummary =
              sheetRes.deletedCount > 0
                ? `Removed ${site.domainName} from Websites Table and explicitly deleted ${sheetRes.deletedCount} matching row(s) from ${sheetRes.tabsUpdated.join(', ')}.`
                : `Removed ${site.domainName} from Websites Table (no matching row found in spreadsheet).`;
            void addLog('Site Deleted', site.domainName, sheetSummary);
            showToast(
              sheetRes.deletedCount > 0
                ? `Deleted ${site.domainName} from Websites Table and Google Sheet.`
                : `Removed ${site.domainName} from Websites Table.`
            );
          } catch (err) {
            const errMsg =
              err instanceof Error ? err.message : 'Google Sheet delete failed';
            setSheetConfig((prev) => ({
              ...prev,
              lastSyncStatus: 'error',
              lastSyncError: errMsg,
            }));
            void addLog(
              'Site Deleted',
              site.domainName,
              `Removed ${site.domainName} from Websites Table; Google Sheet row deletion failed (${errMsg}).`
            );
            showToast(
              `Removed ${site.domainName} locally, but Google Sheet row deletion failed: ${errMsg}`,
              'error'
            );
          }
          return;
        }

        void addLog(
          'Site Deleted',
          site.domainName,
          `Removed ${site.domainName} from Websites Table (Google Sheet history preserved).`
        );
        showToast(`Removed ${site.domainName} from Websites Table.`);
      },
    });
  };

  const handleLoadGmailDraft = async () => {
    if (!accessToken) {
      await handleSignIn();
      return;
    }
    const res = await findOutreachDraft(accessToken, settings.gmailDraftName);
    setDraftLoadStatus(res.message);
    if (res.found && res.subject && res.body) {
      setSettings((prev) => ({
        ...prev,
        englishSubject: res.subject || prev.englishSubject,
        englishBody: res.body || prev.englishBody,
      }));
      showToast(`Loaded Gmail draft "${res.subject}".`);
    } else {
      showToast(res.message);
    }
  };

  const handleGenerateDrafts = async () => {
    if (sites.length === 0) {
      showToast('Import websites first before preparing outreach drafts.', 'error');
      return;
    }

    const researchedCount = sites.filter((s) =>
      isResearchCompleted(s.researchStatus)
    ).length;
    if (researchedCount === 0) {
      showToast(
        'No researched websites ready yet. Run Research All first in the Research Queue.',
        'error'
      );
      return;
    }

    // Track already contacted or active queued emails & domains so we NEVER email the same contact twice
    const contactedEmails = new Set<string>();
    const contactedDomains = new Set<string>();
    for (const s of sites) {
      if (s.emailStatus === 'Sent') {
        if (s.contactEmail) contactedEmails.add(s.contactEmail.toLowerCase());
        contactedDomains.add(s.domainName.toLowerCase());
      }
    }
    for (const d of drafts) {
      if (
        d.approvalStatus === 'Pending Approval' ||
        d.approvalStatus === 'Approved' ||
        d.approvalStatus === 'Sent'
      ) {
        contactedEmails.add(d.toEmail.toLowerCase());
        contactedDomains.add(d.domainName.toLowerCase());
      }
    }

    const newDrafts: OutreachDraft[] = [];
    let skippedNoEmail = 0;
    let skippedInvalid = 0;
    let skippedAlreadyQueuedOrSent = 0;
    const nextSites = [...sites];
    const senderEmail = connectedGmail || '';

    for (let idx = 0; idx < nextSites.length; idx++) {
      const site = nextSites[idx];
      if (!isResearchCompleted(site.researchStatus)) continue;
      if (site.emailStatus !== 'Not Started' && site.emailStatus !== 'Failed') continue;
      if (site.optedOut) continue;

      const email = (site.contactEmail || '').trim();
      if (!email || email.toLowerCase() === 'not found') {
        nextSites[idx] = {
          ...site,
          emailStatus: 'Skipped — No Email',
          remarks: `${site.remarks ? `${site.remarks} · ` : ''}Skipped: missing email`,
        };
        skippedNoEmail++;
        continue;
      }

      const validation = isValidOutreachEmail(email);
      if (!validation.valid) {
        nextSites[idx] = {
          ...site,
          emailStatus: 'Skipped — Invalid Email',
          remarks: `${site.remarks ? `${site.remarks} · ` : ''}Skipped: ${validation.reason}`,
        };
        skippedInvalid++;
        continue;
      }

      if (
        contactedEmails.has(email.toLowerCase()) ||
        contactedDomains.has(site.domainName.toLowerCase())
      ) {
        skippedAlreadyQueuedOrSent++;
        continue;
      }

      contactedEmails.add(email.toLowerCase());
      contactedDomains.add(site.domainName.toLowerCase());

      // Default to the user's configured default English email template
      const lang = 'en' as const;
      const rawSubject = settings.englishSubject;
      const rawBody = settings.englishBody;

      newDrafts.push({
        id: `draft-${site.id}-${Date.now()}-${idx}`,
        siteId: site.id,
        domainName: site.domainName,
        toEmail: email,
        country: site.country,
        category: formatCategoriesString(getSiteCategories(site)),
        categories: getSiteCategories(site),
        language: lang,
        subject: personalizeTemplate(rawSubject, site, settings, senderEmail),
        body: personalizeTemplate(rawBody, site, settings, senderEmail),
        isFollowUp: false,
        followUpNumber: 0,
        approvalStatus: 'Pending Approval',
        createdAtPKT: formatPKTDateTime(new Date()),
      });
    }

    setSites(nextSites);
    if (newDrafts.length > 0) {
      setDrafts((prev) => [...newDrafts, ...prev]);
      await addLog(
        'Draft Created',
        '',
        `Prepared ${newDrafts.length} outreach draft(s) for review.`
      );
    }
    if (skippedNoEmail > 0 || skippedInvalid > 0) {
      await syncSitesIfConnected(nextSites);
    }

    if (newDrafts.length === 0) {
      const parts: string[] = [];
      if (skippedNoEmail > 0) parts.push(`${skippedNoEmail} missing email`);
      if (skippedInvalid > 0) parts.push(`${skippedInvalid} invalid email`);
      if (skippedAlreadyQueuedOrSent > 0) {
        parts.push(`${skippedAlreadyQueuedOrSent} already queued or sent`);
      }
      showToast(
        parts.length > 0
          ? `Prepared 0 new draft(s) (${parts.join(', ')}).`
          : 'No new researched sites eligible for drafts — all researched sites are already queued, sent, or skipped.'
      );
      return;
    }

    showToast(
      `Prepared ${newDrafts.length} draft(s).${
        skippedNoEmail || skippedInvalid
          ? ` Skipped ${skippedNoEmail} missing email, ${skippedInvalid} invalid.`
          : ''
      }`
    );
  };

  const executeDraftRegeneration = async (includeManuallyEdited: boolean) => {
    const curDrafts = draftsRef.current;
    const curSites = sitesRef.current;
    const curSettings = settingsRef.current;
    const senderEmail = connectedGmailRef.current || '';
    const siteById = new Map<string, WebsiteRow>();
    const siteByDomain = new Map<string, WebsiteRow>();
    for (const s of curSites) {
      siteById.set(s.id, s);
      siteByDomain.set(s.domainName.toLowerCase(), s);
    }

    let regeneratedCount = 0;
    let preservedEditedCount = 0;

    const nextDrafts = curDrafts.map((d) => {
      if (!isRegeneratableDraft(d)) {
        return d;
      }
      if (d.isEdited && !includeManuallyEdited) {
        preservedEditedCount++;
        return d;
      }
      const site =
        siteById.get(d.siteId) || siteByDomain.get(d.domainName.toLowerCase());
      regeneratedCount++;
      return regenerateOutreachDraft(d, site, curSettings, senderEmail, replies);
    });

    draftsRef.current = nextDrafts;
    setDrafts(nextDrafts);
    setTemplateRevision((r) => r + 1);

    if (regeneratedCount > 0) {
      await addLog(
        'Draft Created',
        '',
        `Regenerated ${regeneratedCount} outreach draft(s) from updated templates and settings${
          preservedEditedCount > 0
            ? ` (${preservedEditedCount} manually edited draft(s) preserved)`
            : ''
        }; all pending user approval.`
      );
      showToast(
        `Regenerated ${regeneratedCount} draft(s) using updated templates and settings${
          preservedEditedCount > 0
            ? ` (${preservedEditedCount} manually edited draft(s) kept intact)`
            : ''
        }. All drafts remain pending approval.`
      );
    } else if (preservedEditedCount > 0) {
      showToast(
        `Kept all ${preservedEditedCount} manually edited draft(s) untouched.`
      );
    }
  };

  const handleRegenerateDrafts = () => {
    const activeDrafts = draftsRef.current.filter(isRegeneratableDraft);
    if (activeDrafts.length === 0) {
      showToast(
        'No existing unsent outreach drafts to regenerate. Click Prepare Outreach Drafts first.',
        'error'
      );
      return;
    }

    const editedDrafts = activeDrafts.filter((d) => Boolean(d.isEdited));
    const uneditedCount = activeDrafts.length - editedDrafts.length;

    if (editedDrafts.length === 0) {
      void executeDraftRegeneration(false);
      return;
    }

    const previewDetails = editedDrafts
      .slice(0, 12)
      .map((d) => `${d.domainName} — ${d.subject}`);
    if (editedDrafts.length > 12) {
      previewDetails.push(
        `...and ${editedDrafts.length - 12} more edited draft(s)`
      );
    }

    if (uneditedCount > 0) {
      setConfirmState({
        open: true,
        title: 'Regenerate Outreach Drafts?',
        description: `${uneditedCount} unedited draft(s) will be updated with your latest templates and settings, while ${editedDrafts.length} draft(s) have manual edits. Existing email history and previously sent emails will be preserved, and all regenerated drafts will stay Pending Approval.`,
        details: previewDetails,
        confirmLabel: 'Regenerate Drafts',
        tone: 'warning',
        checkboxLabel: `Also overwrite ${editedDrafts.length} manually edited draft(s) (leave unchecked to preserve your edits)`,
        checkboxDefaultChecked: false,
        onConfirm: (overwriteEdited) => {
          setConfirmState((s) => ({ ...s, open: false }));
          void executeDraftRegeneration(Boolean(overwriteEdited));
        },
      });
    } else {
      setConfirmState({
        open: true,
        title: 'Overwrite Manually Edited Drafts?',
        description: `All ${editedDrafts.length} existing draft(s) in the queue have manual edits. Confirm if you want to overwrite them using your latest templates and settings. Sent emails and email history remain preserved, and all drafts stay Pending Approval.`,
        details: previewDetails,
        confirmLabel: 'Overwrite & Regenerate',
        tone: 'warning',
        onConfirm: () => {
          setConfirmState((s) => ({ ...s, open: false }));
          void executeDraftRegeneration(true);
        },
      });
    }
  };

  const requestGeminiOutreachDraft = async (params: {
    domainName: string;
    siteName?: string;
    websiteUrl: string;
    country?: string;
    categories: string[];
    aiOverview?: string;
    qualityAnalysis?: string;
    language: 'en' | 'es';
    emailType?:
      | 'initial'
      | 'stage1'
      | 'stage2'
      | 'stage3'
      | 'deal_confirmation'
      | 'followup'
      | 'reply';
    templateSubject?: string;
    templateBody?: string;
    originalSubject?: string;
    quotedPrice?: string;
    offerPrice?: string;
    stage1Offer?: string;
    stage2Offer?: string;
    dealPrice?: string;
    followUpNumber?: number;
    lastReplyText?: string;
    replyAnalysisSummary?: string;
    conversationHistory?: Array<{
      direction: 'Outgoing' | 'Incoming';
      stageLabel: string;
      subject: string;
      body: string;
      timestampPKT?: string;
    }>;
  }): Promise<{ subject: string; body: string; model: GeminiModelId }> => {
    const curSettings = settingsRef.current;
    const res = await fetch('/api/outreach/generate-draft', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        domainName: params.domainName,
        siteName: params.siteName,
        websiteUrl: params.websiteUrl,
        country: params.country,
        categories: params.categories,
        aiOverview: params.aiOverview,
        qualityAnalysis: params.qualityAnalysis,
        language: params.language,
        emailType: params.emailType || 'initial',
        templateSubject: params.templateSubject,
        templateBody: params.templateBody,
        originalSubject: params.originalSubject,
        quotedPrice: params.quotedPrice,
        offerPrice: params.offerPrice,
        stage1Offer: params.stage1Offer,
        stage2Offer: params.stage2Offer,
        dealPrice: params.dealPrice,
        followUpNumber: params.followUpNumber,
        lastReplyText: params.lastReplyText,
        replyAnalysisSummary: params.replyAnalysisSummary,
        conversationHistory: params.conversationHistory,
        senderName: curSettings.senderName,
        senderCompany: curSettings.senderCompany,
        senderEmail: connectedGmailRef.current || '',
        model: curSettings.geminiModel || 'gemini-4-hydrogen',
      }),
    });

    return parseJsonResponse<{
      subject: string;
      body: string;
      model: GeminiModelId;
    }>(res, `Gemini draft generation for ${params.domainName}`);
  };

  const handleGenerateAiDraftSingle = async (draft: OutreachDraft) => {
    const site = sitesRef.current.find((s) => s.id === draft.siteId);
    const curSettings = settingsRef.current;
    const emailType:
      | 'initial'
      | 'stage1'
      | 'stage2'
      | 'stage3'
      | 'deal_confirmation'
      | 'followup'
      | 'reply' = draft.isNegotiation
      ? draft.negotiationStage === 4
        ? 'deal_confirmation'
        : draft.negotiationStage === 3
          ? 'stage3'
          : draft.negotiationStage === 2
            ? 'stage2'
            : 'stage1'
      : draft.isFollowUp
        ? 'followup'
        : draft.suggestionKind === 'reply'
          ? 'reply'
          : 'initial';

    const templateSubject =
      emailType === 'stage1'
        ? curSettings.stage1Subject
        : emailType === 'stage2'
          ? curSettings.stage2Subject
          : emailType === 'stage3'
            ? curSettings.stage3Subject
            : emailType === 'deal_confirmation'
              ? curSettings.dealConfirmationSubject
              : emailType === 'initial'
                ? curSettings.englishSubject
                : site?.originalEmailSubject || draft.subject;

    const templateBody =
      emailType === 'stage1'
        ? curSettings.stage1Body
        : emailType === 'stage2'
          ? curSettings.stage2Body
          : emailType === 'stage3'
            ? curSettings.stage3Body
            : emailType === 'deal_confirmation'
              ? curSettings.dealConfirmationBody
              : emailType === 'initial'
                ? curSettings.englishBody
                : draft.body;

    const matchedReply =
      replies.find((r) => draft.replyMessageId && r.messageId === draft.replyMessageId) ||
      replies.find((r) => r.siteId === draft.siteId);
    const lastReplyText = matchedReply
      ? matchedReply.translatedBodyEn || matchedReply.bodyText
      : site?.negotiationResponse || '';

    setGeneratingAiDraftId(draft.id);
    try {
      const generated = await requestGeminiOutreachDraft({
        domainName: site?.domainName || draft.domainName,
        siteName: site?.siteName,
        websiteUrl: site?.websiteUrl || `https://${draft.domainName}`,
        country: site?.country || draft.country,
        categories: site
          ? getSiteCategories(site)
          : draft.categories || [draft.category].filter(Boolean),
        aiOverview: site?.aiOverview,
        qualityAnalysis: site?.qualityAnalysis,
        language: 'en',
        emailType,
        templateSubject,
        templateBody,
        originalSubject: site?.originalEmailSubject || draft.subject,
        quotedPrice: site?.quotedPrice,
        offerPrice: draft.negotiationOffer,
        stage1Offer: site?.negotiationOffer,
        stage2Offer: site?.negotiationStage2Offer,
        dealPrice: draft.dealPrice || site?.finalPrice,
        followUpNumber: draft.followUpNumber,
        lastReplyText,
        replyAnalysisSummary: matchedReply?.replyAnalysisSummary,
        conversationHistory: (site?.emailHistory || []).slice(-8).map((h) => ({
          direction: h.direction,
          stageLabel: h.stageLabel,
          subject: h.translatedSubject || h.subject,
          body: h.translatedBody || h.body,
          timestampPKT: h.timestampPKT,
        })),
      });

      const existing = draftsRef.current.find((d) => d.id === draft.id) || draft;
      upsertInboxDraftState({
        ...existing,
        subject: generated.subject,
        body: generated.body,
        isEdited: true,
        isGeminiGenerated: true,
      });
      showToast(
        `Generated Gemini draft for ${draft.domainName} (${generated.model}) — awaiting your review before sending.`
      );
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Gemini draft generation failed.',
        'error'
      );
    } finally {
      setGeneratingAiDraftId((cur) => (cur === draft.id ? null : cur));
    }
  };

  const handleGenerateAiDrafts = async () => {
    if (sites.length === 0) {
      showToast('Import websites first before generating AI drafts.', 'error');
      return;
    }

    const researchedCount = sites.filter((s) =>
      isResearchCompleted(s.researchStatus)
    ).length;
    if (researchedCount === 0) {
      showToast(
        'No researched websites ready yet. Run Research All first in the Research Queue.',
        'error'
      );
      return;
    }

    const contactedEmails = new Set<string>();
    const contactedDomains = new Set<string>();
    for (const s of sites) {
      if (s.emailStatus === 'Sent') {
        if (s.contactEmail) contactedEmails.add(s.contactEmail.toLowerCase());
        contactedDomains.add(s.domainName.toLowerCase());
      }
    }
    for (const d of drafts) {
      if (
        d.approvalStatus === 'Pending Approval' ||
        d.approvalStatus === 'Approved' ||
        d.approvalStatus === 'Sent'
      ) {
        contactedEmails.add(d.toEmail.toLowerCase());
        contactedDomains.add(d.domainName.toLowerCase());
      }
    }

    const eligibleSites: WebsiteRow[] = [];
    let skippedNoEmail = 0;
    let skippedInvalid = 0;
    let nextSites = [...sites];

    for (let idx = 0; idx < nextSites.length; idx++) {
      const site = nextSites[idx];
      if (!isResearchCompleted(site.researchStatus)) continue;
      if (site.emailStatus !== 'Not Started' && site.emailStatus !== 'Failed') continue;
      if (site.optedOut) continue;

      const email = (site.contactEmail || '').trim();
      if (!email || email.toLowerCase() === 'not found') {
        nextSites[idx] = {
          ...site,
          emailStatus: 'Skipped — No Email',
          remarks: `${site.remarks ? `${site.remarks} · ` : ''}Skipped: missing email`,
        };
        skippedNoEmail++;
        continue;
      }

      const validation = isValidOutreachEmail(email);
      if (!validation.valid) {
        nextSites[idx] = {
          ...site,
          emailStatus: 'Skipped — Invalid Email',
          remarks: `${site.remarks ? `${site.remarks} · ` : ''}Skipped: ${validation.reason}`,
        };
        skippedInvalid++;
        continue;
      }

      if (
        contactedEmails.has(email.toLowerCase()) ||
        contactedDomains.has(site.domainName.toLowerCase())
      ) {
        continue;
      }

      contactedEmails.add(email.toLowerCase());
      contactedDomains.add(site.domainName.toLowerCase());
      eligibleSites.push(site);
    }

    setSites(nextSites);
    if (skippedNoEmail > 0 || skippedInvalid > 0) {
      await syncSitesIfConnected(nextSites);
    }

    if (eligibleSites.length === 0) {
      showToast(
        'No new researched sites eligible for drafts — use "Generate with Gemini" on any existing pending draft card to personalize it.'
      );
      return;
    }

    setIsGeneratingAiBatch(true);
    const createdDrafts: OutreachDraft[] = [];
    let batchErrorMessage = '';
    try {
      for (let i = 0; i < eligibleSites.length; i++) {
        const site = eligibleSites[i];
        const lang: 'en' = 'en';
        const categories = getSiteCategories(site);
        try {
          const generated = await requestGeminiOutreachDraft({
            domainName: site.domainName,
            siteName: site.siteName,
            websiteUrl: site.websiteUrl,
            country: site.country,
            categories,
            aiOverview: site.aiOverview,
            qualityAnalysis: site.qualityAnalysis,
            language: lang,
          });
          const draft: OutreachDraft = {
            id: `ai-draft-${site.id}-${Date.now()}-${i}`,
            siteId: site.id,
            domainName: site.domainName,
            toEmail: site.contactEmail.trim(),
            country: site.country,
            category: formatCategoriesString(categories),
            categories,
            language: lang,
            subject: generated.subject,
            body: generated.body,
            isFollowUp: false,
            followUpNumber: 0,
            approvalStatus: 'Pending Approval',
            createdAtPKT: formatPKTDateTime(new Date()),
          };
          createdDrafts.push(draft);
          setDrafts((prev) => [draft, ...prev]);
        } catch (err) {
          const typedErr = err as Error & { status?: number; code?: string };
          batchErrorMessage =
            typedErr?.message || 'Gemini AI draft generation failed.';
          break;
        }
      }
    } finally {
      setIsGeneratingAiBatch(false);
    }

    if (createdDrafts.length > 0) {
      await addLog(
        'Draft Created',
        '',
        `Prepared ${createdDrafts.length} Gemini AI outreach draft(s) for approval.`
      );
    }

    if (batchErrorMessage) {
      showToast(
        createdDrafts.length > 0
          ? `Prepared ${createdDrafts.length} AI draft(s) before pausing: ${batchErrorMessage}`
          : batchErrorMessage,
        'error'
      );
      return;
    }

    showToast(`Prepared ${createdDrafts.length} personalized Gemini AI draft(s).`);
  };

  const executeSingleDraftSend = async (
    draft: OutreachDraft
  ): Promise<'sent' | 'failed' | 'stop'> => {
    const token = accessTokenRef.current;
    const senderEmail = connectedGmailRef.current;
    const curSettings = settingsRef.current;
    const curSites = sitesRef.current;
    const curLogs = activityLogRef.current;

    if (!token || !senderEmail) {
      showToast(
        'Gmail session is not authorized. Please click "Authorize Gmail to Send" and sign in with Google.',
        'error'
      );
      return 'stop';
    }

    const dailyStats = getDailyStatsPKT(curSites, curLogs);
    if (dailyStats.sentToday >= curSettings.dailyEmailLimit) {
      showToast(
        `Daily outreach limit (${curSettings.dailyEmailLimit}/day PKT) reached.`,
        'error'
      );
      return 'stop';
    }

    if (curSettings.outreachPaused) {
      showToast('Outreach is paused due to bounce rate safety threshold.', 'error');
      return 'stop';
    }

    const latestDraftSnapshot = draftsRef.current.find((d) => d.id === draft.id);
    if (latestDraftSnapshot?.approvalStatus === 'Sent') {
      return 'sent';
    }
    if (sendingDraftIdRef.current && sendingDraftIdRef.current !== draft.id) {
      return 'stop';
    }

    const emailCheck = isValidOutreachEmail(draft.toEmail);
    if (!emailCheck.valid) {
      const reason = emailCheck.reason || 'Invalid recipient email address.';
      const nextDrafts = draftsRef.current.map((d) =>
        d.id === draft.id
          ? {
              ...d,
              approvalStatus: 'Failed' as const,
              queuedForAutoSend: false,
              scheduledSendAtMs: undefined,
              scheduledForPKT: undefined,
              sendAttempts: (d.sendAttempts || 0) + 1,
              errorReason: reason,
            }
          : d
      );
      draftsRef.current = nextDrafts;
      setDrafts(nextDrafts);
      await addLog('Email Failed', draft.domainName, reason);
      showToast(`Cannot send to ${draft.domainName}: ${reason}`, 'error');
      return 'failed';
    }

    // Prevent duplicate Stage 1, Stage 2, Stage 3, or Deal Confirmation emails
    const targetSite = curSites.find((s) => s.id === draft.siteId);
    if (draft.isNegotiation) {
      const stageNum = draft.negotiationStage || 1;
      const siteStage = targetSite?.negotiationStage || 'None';

      const duplicateStage1 =
        stageNum === 1 &&
        (siteStage === 'Stage 1 — Offer Sent' ||
          siteStage === 'Stage 1 — Offer Sent (20%)' ||
          siteStage === 'Stage 1 — Initial Offer Sent (20%)' ||
          siteStage === 'Stage 1 — Response Received' ||
          siteStage === 'Awaiting Publisher Response' ||
          siteStage === 'Counteroffer Received' ||
          siteStage === 'Stage 2 — Second Offer Queued' ||
          siteStage === 'Stage 2 — Offer Sent (35%)' ||
          siteStage === 'Stage 2 — Second Offer Sent (35%)' ||
          siteStage === 'Stage 3 — Best Rate Queued' ||
          siteStage === 'Stage 3 — Best Rate Requested' ||
          siteStage === 'Deal Confirmation Queued' ||
          siteStage === 'Deal Confirmed' ||
          siteStage === 'Negotiation Rejected' ||
          siteStage === 'Accepted' ||
          siteStage === 'Open for Stage 3' ||
          siteStage === 'Awaiting Final Approval' ||
          siteStage === 'Negotiation Completed' ||
          siteStage === 'Finalized');

      const duplicateStage2 =
        stageNum === 2 &&
        (Boolean(targetSite?.negotiationStage2SentAtPKT) ||
          siteStage === 'Stage 2 — Offer Sent (35%)' ||
          siteStage === 'Stage 2 — Second Offer Sent (35%)' ||
          siteStage === 'Stage 3 — Best Rate Queued' ||
          siteStage === 'Stage 3 — Best Rate Requested' ||
          siteStage === 'Deal Confirmation Queued' ||
          siteStage === 'Deal Confirmed' ||
          siteStage === 'Negotiation Rejected' ||
          siteStage === 'Accepted' ||
          siteStage === 'Open for Stage 3' ||
          siteStage === 'Awaiting Final Approval' ||
          siteStage === 'Negotiation Completed' ||
          siteStage === 'Finalized');

      const duplicateStage3 =
        stageNum === 3 &&
        (Boolean(targetSite?.negotiationStage3SentAtPKT) ||
          siteStage === 'Stage 3 — Best Rate Requested' ||
          siteStage === 'Deal Confirmation Queued' ||
          siteStage === 'Deal Confirmed' ||
          siteStage === 'Negotiation Rejected' ||
          siteStage === 'Accepted' ||
          siteStage === 'Awaiting Final Approval' ||
          siteStage === 'Negotiation Completed' ||
          siteStage === 'Finalized');

      const duplicateDealConfirm =
        stageNum === 4 &&
        (Boolean(targetSite?.dealConfirmedAtPKT) ||
          siteStage === 'Deal Confirmed' ||
          siteStage === 'Finalized');

      const alreadySentDraft = draftsRef.current.some(
        (d) =>
          d.id !== draft.id &&
          d.isNegotiation &&
          (d.negotiationStage || 1) === stageNum &&
          (d.siteId === draft.siteId ||
            d.domainName.toLowerCase() === draft.domainName.toLowerCase()) &&
          d.approvalStatus === 'Sent'
      );

      if (
        duplicateStage1 ||
        duplicateStage2 ||
        duplicateStage3 ||
        duplicateDealConfirm ||
        alreadySentDraft
      ) {
        const label =
          stageNum === 4
            ? 'Deal Confirmation'
            : `Stage ${stageNum} negotiation`;
        const nextDrafts = draftsRef.current.map((d) =>
          d.id === draft.id
            ? {
                ...d,
                approvalStatus: 'Skipped' as const,
                queuedForAutoSend: false,
                scheduledSendAtMs: undefined,
                scheduledForPKT: undefined,
                errorReason: `Duplicate ${label} prevented.`,
              }
            : d
        );
        draftsRef.current = nextDrafts;
        setDrafts(nextDrafts);
        showToast(
          `Duplicate prevented: ${label} already sent for ${draft.domainName}.`,
          'error'
        );
        return 'failed';
      }
    }

    sendingDraftIdRef.current = draft.id;
    setSendingDraftId(draft.id);
    try {
      let outgoingSubject = draft.subject;
      let outgoingToEmail = draft.toEmail;
      let outgoingThreadId =
        draft.threadId || targetSite?.replyThreadId || targetSite?.gmailThreadId || undefined;
      let inReplyTo: string | undefined;
      let references: string | undefined;
      let threadOriginalSubject: string | undefined;

      // Part 3: Always send negotiation messages as replies within the active/original Gmail thread
      if (draft.isNegotiation) {
        const threadToInspect = (
          targetSite?.replyThreadId ||
          outgoingThreadId ||
          targetSite?.gmailThreadId ||
          ''
        ).trim();
        const threadCheck = await inspectGmailThreadForReply(
          token,
          threadToInspect,
          senderEmail,
          targetSite?.gmailThreadId
        );

        if (!threadCheck.found || !threadCheck.threadId) {
          if (threadCheck.authExpired) {
            clearAccessToken();
            accessTokenRef.current = null;
            setAccessToken(null);
          }
          const manualReason =
            threadCheck.error ||
            'Original Gmail thread could not be identified. Manual review required.';
          const nextDrafts = draftsRef.current.map((d) =>
            d.id === draft.id
              ? {
                  ...d,
                  approvalStatus: 'Failed' as const,
                  queuedForAutoSend: false,
                  scheduledSendAtMs: undefined,
                  scheduledForPKT: undefined,
                  sendAttempts: (d.sendAttempts || 0) + 1,
                  errorReason: manualReason,
                }
              : d
          );
          draftsRef.current = nextDrafts;
          setDrafts(nextDrafts);
          const flaggedSites = sitesRef.current.map((s) =>
            s.id === draft.siteId
              ? {
                  ...s,
                  negotiationStage: 'Manual Review Required' as const,
                  negotiationOutcome: 'Manual Review Required' as const,
                  remarks: `${s.remarks ? `${s.remarks} · ` : ''}Stopped: ${manualReason}`,
                }
              : s
          );
          sitesRef.current = flaggedSites;
          setSites(flaggedSites);
          await syncSitesIfConnected(flaggedSites);
          await addLog('Email Failed', draft.domainName, manualReason);
          showToast(`${draft.domainName}: ${manualReason}`, 'error');
          return threadCheck.authExpired ? 'stop' : 'failed';
        }

        // Check actual Gmail thread sent history (supporting both default and edited custom templates) to prevent duplicates
        const stageNum = draft.negotiationStage || 1;
        const defaultFingerprint =
          stageNum === 1
            ? 'would you be willing to offer this placement for'
            : stageNum === 2
              ? 'per post and look forward to building a lasting collaboration'
              : stageNum === 3
                ? 'best discounted rate for long-term cooperation'
                : 'we agree to the rate of';
        const customTemplateBody =
          stageNum === 1
            ? curSettings.stage1Body
            : stageNum === 2
              ? curSettings.stage2Body
              : stageNum === 3
                ? curSettings.stage3Body
                : curSettings.dealConfirmationBody;
        const customSnippet = extractTemplateSignatureSnippet(customTemplateBody);
        const draftSnippet = extractTemplateSignatureSnippet(draft.body);
        const alreadyInGmailHistory = (threadCheck.sentBodies || []).some((b) => {
          const norm = b.replace(/\s+/g, ' ').trim().toLowerCase();
          return (
            norm.includes(defaultFingerprint) ||
            (customSnippet && norm.includes(customSnippet)) ||
            (draftSnippet && norm.includes(draftSnippet))
          );
        });
        if (alreadyInGmailHistory) {
          const dupMsg = `Gmail thread history already contains Stage ${stageNum === 4 ? 'Deal Confirmation' : stageNum}. Duplicate send blocked.`;
          const nextDrafts = draftsRef.current.map((d) =>
            d.id === draft.id
              ? {
                  ...d,
                  approvalStatus: 'Skipped' as const,
                  queuedForAutoSend: false,
                  scheduledSendAtMs: undefined,
                  scheduledForPKT: undefined,
                  errorReason: dupMsg,
                }
              : d
          );
          draftsRef.current = nextDrafts;
          setDrafts(nextDrafts);
          showToast(`${draft.domainName}: ${dupMsg}`, 'error');
          return 'failed';
        }

        outgoingThreadId = threadCheck.threadId;
        threadOriginalSubject = threadCheck.originalSubject;
        outgoingSubject = draft.isEdited
          ? draft.subject || threadCheck.replySubject || ''
          : threadCheck.replySubject || draft.subject;
        outgoingToEmail = draft.isEdited
          ? draft.toEmail || threadCheck.recipientEmail || ''
          : draft.toEmail || threadCheck.recipientEmail || '';
        inReplyTo = threadCheck.inReplyTo;
        references = threadCheck.references;
      } else if (
        (draft.isFollowUp || draft.replyMessageId || draft.suggestionKind === 'reply') &&
        outgoingThreadId
      ) {
        const threadCheck = await inspectGmailThreadForReply(
          token,
          outgoingThreadId,
          senderEmail,
          targetSite?.gmailThreadId
        );
        if (threadCheck.found && threadCheck.threadId) {
          outgoingThreadId = threadCheck.threadId;
          threadOriginalSubject = threadCheck.originalSubject;
          if (!draft.isEdited && threadCheck.replySubject && !draft.subject) {
            outgoingSubject = threadCheck.replySubject;
          }
          inReplyTo = threadCheck.inReplyTo;
          references = threadCheck.references;
        }
      }

      const res = await sendGmailEmail(token, {
        fromEmail: senderEmail,
        fromName: curSettings.senderName,
        toEmail: outgoingToEmail,
        subject: outgoingSubject,
        body: draft.body,
        threadId: outgoingThreadId,
        inReplyTo,
        references,
      });

      const nowPKT = formatPKTDateTime(new Date());

      if (res.ok && res.messageId) {
        lastAutoSendAtMsRef.current = Date.now();
        const nextSentDrafts = draftsRef.current.map((d) =>
          d.id === draft.id
            ? {
                ...d,
                subject: outgoingSubject,
                toEmail: outgoingToEmail,
                threadId: res.threadId || outgoingThreadId,
                approvalStatus: 'Sent' as const,
                queuedForAutoSend: false,
                scheduledSendAtMs: undefined,
                scheduledForPKT: undefined,
                errorReason: undefined,
              }
            : d
        );
        draftsRef.current = nextSentDrafts;
        setDrafts(nextSentDrafts);

        const isInboxReply =
          draft.suggestionKind === 'reply' ||
          (!draft.isNegotiation && !draft.isFollowUp && Boolean(draft.replyMessageId));
        const negStage = draft.negotiationStage || 1;
        const stageLabel: EmailHistoryStageLabel = draft.isNegotiation
          ? negStage === 4
            ? 'Deal Confirmation'
            : negStage === 3
              ? 'Stage 3 (Best Rate)'
              : negStage === 2
                ? 'Stage 2 (35%)'
                : 'Stage 1 (20%)'
          : draft.isFollowUp
            ? draft.followUpNumber === 2
              ? 'Follow-Up #2'
              : 'Follow-Up #1'
            : isInboxReply
              ? 'Reply Sent'
              : 'Initial Contact';

        const sentHistoryEntry: EmailHistoryEntry = {
          id: res.messageId,
          direction: 'Outgoing',
          stageLabel,
          fromEmail: senderEmail,
          toEmail: outgoingToEmail,
          subject: outgoingSubject,
          body: draft.body,
          timestampPKT: nowPKT,
          threadId: res.threadId || outgoingThreadId || '',
          extractedPrice: draft.dealPrice || draft.negotiationOffer || undefined,
          statusSnapshot: draft.isNegotiation
            ? negStage === 4
              ? 'Deal Confirmed'
              : `Stage ${negStage} Sent`
            : isInboxReply
              ? 'Reply Sent'
              : 'Initial Contact Sent',
        };

        let updatedSites = sitesRef.current.map((s) => {
          if (s.id !== draft.siteId) return s;
          const nextHistory = mergeEmailHistory(s.emailHistory, [sentHistoryEntry]);

          if (draft.isNegotiation) {
            const preservedGmailThreadId = s.gmailThreadId || res.threadId || '';
            const nextReplyThreadId =
              res.threadId && res.threadId !== preservedGmailThreadId
                ? res.threadId
                : s.replyThreadId;
            if (negStage === 4) {
              const confirmedPrice =
                draft.dealPrice || draft.negotiationOffer || s.finalPrice || '';
              const nextSite: WebsiteRow = {
                ...s,
                gmailThreadId: preservedGmailThreadId,
                replyThreadId: nextReplyThreadId,
                originalEmailSubject: threadOriginalSubject || s.originalEmailSubject,
                finalPrice: confirmedPrice,
                negotiationStage: 'Deal Confirmed',
                negotiationOutcome: 'Deal Confirmed',
                dealStatus: 'Deal Confirmed',
                paymentMethod: 'PayPal or Payoneer',
                backlinkTerms: 'Do-follow backlink',
                dealConfirmedAtPKT: nowPKT,
                dealConfirmationEmailBody: draft.body,
                dealConfirmationSentAtPKT: nowPKT,
                emailHistory: nextHistory,
                remarks: `${s.remarks ? `${s.remarks} · ` : ''}Deal Confirmed at ${confirmedPrice} (Do-follow, PayPal/Payoneer) on ${nowPKT}`,
              };
              return nextSite;
            }
            if (negStage === 3) {
              return {
                ...s,
                gmailThreadId: preservedGmailThreadId,
                replyThreadId: nextReplyThreadId,
                originalEmailSubject: threadOriginalSubject || s.originalEmailSubject,
                negotiationStage: 'Stage 3 — Best Rate Requested' as const,
                negotiationStage3SentAtPKT: nowPKT,
                stage3EmailBody: draft.body,
                emailHistory: nextHistory,
                dealStatus: 'Stage 3 Sent',
                negotiationOutcome: 'In Progress' as const,
                remarks: `${s.remarks ? `${s.remarks} · ` : ''}Stage 3 best discounted rate requested on ${nowPKT}`,
              };
            }
            if (negStage === 2) {
              return {
                ...s,
                gmailThreadId: preservedGmailThreadId,
                replyThreadId: nextReplyThreadId,
                originalEmailSubject: threadOriginalSubject || s.originalEmailSubject,
                negotiationStage: 'Stage 2 — Offer Sent (35%)' as const,
                negotiationStage2Offer:
                  draft.negotiationOffer || s.negotiationStage2Offer || '',
                negotiationStage2SentAtPKT: nowPKT,
                stage2EmailBody: draft.body,
                emailHistory: nextHistory,
                dealStatus: 'Stage 2 Sent',
                negotiationOutcome: 'In Progress' as const,
                remarks: `${s.remarks ? `${s.remarks} · ` : ''}Stage 2 offer (${draft.negotiationOffer || ''}) sent on ${nowPKT}`,
              };
            }
            return {
              ...s,
              gmailThreadId: preservedGmailThreadId,
              replyThreadId: nextReplyThreadId,
              originalEmailSubject: threadOriginalSubject || s.originalEmailSubject,
              negotiationStage: 'Stage 1 — Offer Sent (20%)' as const,
              negotiationOffer: draft.negotiationOffer || s.negotiationOffer || '',
              negotiationSentAtPKT: nowPKT,
              stage1EmailBody: draft.body,
              emailHistory: nextHistory,
              dealStatus: 'Stage 1 Sent',
              negotiationOutcome: 'In Progress' as const,
              remarks: `${s.remarks ? `${s.remarks} · ` : ''}Stage 1 offer (${draft.negotiationOffer || ''}) sent on ${nowPKT}`,
            };
          }
          if (isInboxReply) {
            const preservedGmailThreadId = s.gmailThreadId || res.threadId || '';
            const nextReplyThreadId =
              res.threadId && res.threadId !== preservedGmailThreadId
                ? res.threadId
                : s.replyThreadId;
            return {
              ...s,
              emailStatus: 'Sent' as const,
              gmailThreadId: preservedGmailThreadId,
              replyThreadId: nextReplyThreadId,
              originalEmailSubject: s.originalEmailSubject || threadOriginalSubject || outgoingSubject,
              emailHistory: nextHistory,
              dealStatus: computeDealStatus(s),
              remarks: `${s.remarks ? `${s.remarks} · ` : ''}Reply sent to ${outgoingToEmail} on ${nowPKT}`,
            };
          }
          const nextFollowCount = draft.isFollowUp ? draft.followUpNumber : 0;
          const nextFollowDate =
            nextFollowCount < 2
              ? addDaysPKT(nowPKT, nextFollowCount === 0 ? 5 : 10)
              : '';
          return {
            ...s,
            emailSentDate: draft.isFollowUp ? s.emailSentDate || nowPKT : nowPKT,
            emailStatus: 'Sent' as const,
            gmailThreadId: res.threadId || s.gmailThreadId,
            gmailMessageId: res.messageId || s.gmailMessageId,
            originalEmailSubject: draft.isFollowUp
              ? s.originalEmailSubject || outgoingSubject
              : outgoingSubject,
            initialEmailBody: draft.isFollowUp
              ? s.initialEmailBody || ''
              : draft.body,
            emailHistory: nextHistory,
            dealStatus: computeDealStatus({
              ...s,
              emailStatus: 'Sent',
            }),
            senderAccount: senderEmail,
            followUpCount: nextFollowCount,
            nextFollowUpDate: nextFollowDate,
          };
        });

        sitesRef.current = updatedSites;
        setSites(updatedSites);

        // Save to Google Sheets & verify + archive on Deal Confirmation
        const curSheetCfg = sheetConfigRef.current;
        if (draft.isNegotiation && negStage === 4) {
          const confirmedSite = updatedSites.find((s) => s.id === draft.siteId);
          if (confirmedSite && curSheetCfg.spreadsheetId) {
            const archiveRes = await verifyAndArchiveDealInSpreadsheet(
              token,
              curSheetCfg.spreadsheetId,
              curSheetCfg,
              confirmedSite,
              updatedSites
            );
            if (archiveRes.verified) {
              updatedSites = updatedSites.map((s) =>
                s.id === draft.siteId
                  ? {
                      ...s,
                      negotiationStage: 'Spreadsheet Archived' as const,
                      negotiationOutcome: 'Spreadsheet Archived' as const,
                      dealStatus: 'Spreadsheet Archived',
                      spreadsheetVerifiedAtPKT: nowPKT,
                      spreadsheetSyncError: '',
                      remarks: `${s.remarks ? `${s.remarks} · ` : ''}Verified & archived in Google Sheets on ${nowPKT}`,
                    }
                  : s
              );
              sitesRef.current = updatedSites;
              setSites(updatedSites);
              await addLog(
                'Deal Archived',
                draft.domainName,
                `Confirmed deal verified in Final Results & Outreach Master in Google Sheets; removed ${draft.domainName} from active negotiations.`
              );
              showToast(
                `Deal Confirmed at ${confirmedSite.finalPrice} & verified in Google Sheets — moved to Spreadsheet Archive.`
              );
              return 'sent';
            } else {
              updatedSites = updatedSites.map((s) =>
                s.id === draft.siteId
                  ? {
                      ...s,
                      spreadsheetSyncError:
                        archiveRes.error || 'Spreadsheet verification failed.',
                    }
                  : s
              );
              sitesRef.current = updatedSites;
              setSites(updatedSites);
              showToast(
                `Deal Confirmed, but Google Sheet verification failed (${archiveRes.error}). Record kept in active negotiations for retry.`,
                'error'
              );
              return 'sent';
            }
          } else if (confirmedSite) {
            updatedSites = updatedSites.map((s) =>
              s.id === draft.siteId
                ? {
                    ...s,
                    spreadsheetSyncError:
                      'No Google Sheet connected yet. Connect a sheet to verify & archive this deal.',
                  }
                : s
            );
            sitesRef.current = updatedSites;
            setSites(updatedSites);
          }
        } else {
          await syncSitesIfConnected(updatedSites);
        }

        await addLog(
          draft.isNegotiation
            ? negStage === 4
              ? 'Deal Confirmed'
              : 'Negotiation Sent'
            : 'Email Sent',
          draft.domainName,
          draft.isNegotiation
            ? negStage === 4
              ? `Deal Confirmed at ${draft.dealPrice || draft.negotiationOffer} with ${outgoingToEmail} (Thread ${res.threadId})`
              : negStage === 3
                ? `Stage 3 best discounted rate requested from ${outgoingToEmail} (Thread ${res.threadId})`
                : `Stage ${negStage} offer ${draft.negotiationOffer || ''} sent to ${outgoingToEmail} (Thread ${res.threadId})`
            : `Gmail confirmed send to ${outgoingToEmail} (Thread ${res.threadId})`
        );
        showToast(
          draft.isNegotiation
            ? negStage === 4
              ? `Deal Confirmed with ${draft.domainName} at ${draft.dealPrice || draft.negotiationOffer}! Connect/sync Google Sheet to archive.`
              : negStage === 3
                ? `Stage 3 best-rate request sent in thread to ${outgoingToEmail}`
                : `Stage ${negStage} negotiation offer (${draft.negotiationOffer}) sent in thread to ${outgoingToEmail}`
            : `Email sent to ${outgoingToEmail}`
        );
        return 'sent';
      }

      const reason = res.error || 'Unknown Gmail API error';
      if (res.authExpired) {
        clearAccessToken();
        accessTokenRef.current = null;
        setAccessToken(null);
      }

      const nextFailedDrafts = draftsRef.current.map((d) =>
        d.id === draft.id
          ? {
              ...d,
              approvalStatus: 'Failed' as const,
              queuedForAutoSend: false,
              scheduledSendAtMs: undefined,
              scheduledForPKT: undefined,
              sendAttempts: (d.sendAttempts || 0) + 1,
              errorReason: reason,
            }
          : d
      );
      draftsRef.current = nextFailedDrafts;
      setDrafts(nextFailedDrafts);

      const updatedSites = sitesRef.current.map((s) => {
        if (s.id !== draft.siteId) return s;
        if (draft.isNegotiation) {
          return {
            ...s,
            remarks: `${s.remarks ? `${s.remarks} · ` : ''}Stage ${draft.negotiationStage || 1} negotiation send error: ${reason}`,
          };
        }
        return {
          ...s,
          emailStatus: 'Failed' as const,
          remarks: `${s.remarks ? `${s.remarks} · ` : ''}Gmail error: ${reason}`,
        };
      });
      sitesRef.current = updatedSites;
      setSites(updatedSites);
      await syncSitesIfConnected(updatedSites);
      await addLog('Email Failed', draft.domainName, reason);
      showToast(`Failed to send to ${draft.toEmail}: ${reason}`, 'error');
      return res.authExpired ? 'stop' : 'failed';
    } catch (err) {
      const reason =
        err instanceof Error ? err.message : 'Unexpected error while sending email.';
      const nextFailedDrafts = draftsRef.current.map((d) =>
        d.id === draft.id
          ? {
              ...d,
              approvalStatus: 'Failed' as const,
              queuedForAutoSend: false,
              scheduledSendAtMs: undefined,
              scheduledForPKT: undefined,
              sendAttempts: (d.sendAttempts || 0) + 1,
              errorReason: reason,
            }
          : d
      );
      draftsRef.current = nextFailedDrafts;
      setDrafts(nextFailedDrafts);
      const updatedSites = sitesRef.current.map((s) =>
        s.id === draft.siteId && !draft.isNegotiation
          ? {
              ...s,
              emailStatus: 'Failed' as const,
              remarks: `${s.remarks ? `${s.remarks} · ` : ''}Send error: ${reason}`,
            }
          : s
      );
      sitesRef.current = updatedSites;
      setSites(updatedSites);
      await addLog('Email Failed', draft.domainName, reason);
      showToast(`Send error for ${draft.toEmail}: ${reason}`, 'error');
      return 'failed';
    } finally {
      if (sendingDraftIdRef.current === draft.id) {
        sendingDraftIdRef.current = null;
      }
      setSendingDraftId((cur) => (cur === draft.id ? null : cur));
    }
  };

  const handleSendApprovedSingle = async (draft: OutreachDraft) => {
    if (!accessTokenRef.current || !connectedGmailRef.current) {
      await handleSignIn();
      return;
    }

    setConfirmState({
      open: true,
      title: `Send email to ${draft.domainName}?`,
      description: `This will send a real email from ${connectedGmailRef.current} (${settingsRef.current.senderName}) to ${draft.toEmail}.`,
      details: [`To: ${draft.toEmail}`, `Subject: ${draft.subject}`],
      confirmLabel: 'Confirm & Send Email',
      tone: 'primary',
      onConfirm: async () => {
        setConfirmState((s) => ({ ...s, open: false }));
        const latestDraft =
          draftsRef.current.find((d) => d.id === draft.id) || draft;
        await executeSingleDraftSend(latestDraft);
      },
    });
  };

  // Automatic sending queue for explicitly approved emails with random consecutive delay
  useEffect(() => {
    const hasWaiting = drafts.some(
      (d) =>
        d.approvalStatus === 'Approved' &&
        d.queuedForAutoSend &&
        typeof d.scheduledSendAtMs === 'number' &&
        d.scheduledSendAtMs > Date.now()
    );
    if (!hasWaiting) return;
    setQueueNowMs(Date.now());
    const timer = setInterval(() => {
      setQueueNowMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, [drafts]);

  useEffect(() => {
    if (
      autoQueuePaused ||
      settings.outreachPaused ||
      !accessToken ||
      !connectedGmail ||
      sendingDraftId ||
      autoQueueProcessingRef.current
    ) {
      return;
    }

    const queuedDrafts = drafts
      .filter((d) => d.approvalStatus === 'Approved' && d.queuedForAutoSend)
      .sort((a, b) => (a.scheduledSendAtMs ?? 0) - (b.scheduledSendAtMs ?? 0));

    if (queuedDrafts.length === 0) return;

    const dailyStats = getDailyStatsPKT(sitesRef.current, activityLogRef.current);
    if (dailyStats.sentToday >= settings.dailyEmailLimit) {
      return;
    }

    const nextDraft = queuedDrafts[0];
    const now = Date.now();
    const minGapMs =
      Math.max(0, Number(settings.minDelayMinutes) || 0) * 60 * 1000;
    const rawTargetMs = nextDraft.scheduledSendAtMs ?? now;

    if (
      lastAutoSendAtMsRef.current > 0 &&
      rawTargetMs < lastAutoSendAtMsRef.current + minGapMs
    ) {
      const adjustedMs =
        lastAutoSendAtMsRef.current +
        computeRandomQueueDelayMs(
          settings.minDelayMinutes,
          settings.maxDelayMinutes
        );
      const adjustedPKT = formatPKTDateTime(new Date(adjustedMs));
      const nextDrafts = draftsRef.current.map((d) =>
        d.id === nextDraft.id
          ? { ...d, scheduledSendAtMs: adjustedMs, scheduledForPKT: adjustedPKT }
          : d
      );
      draftsRef.current = nextDrafts;
      setDrafts(nextDrafts);
      return;
    }

    const waitMs = Math.max(0, rawTargetMs - now);

    const timer = setTimeout(async () => {
      if (
        autoQueueProcessingRef.current ||
        sendingDraftIdRef.current ||
        autoQueuePausedRef.current ||
        settingsRef.current.outreachPaused ||
        !accessTokenRef.current ||
        !connectedGmailRef.current
      ) {
        return;
      }

      const latestDraft = draftsRef.current.find((d) => d.id === nextDraft.id);
      if (
        !latestDraft ||
        latestDraft.approvalStatus !== 'Approved' ||
        !latestDraft.queuedForAutoSend
      ) {
        return;
      }

      autoQueueProcessingRef.current = true;
      try {
        const outcome = await executeSingleDraftSend(latestDraft);
        if (outcome === 'stop') {
          setAutoQueuePaused(true);
        }
      } finally {
        autoQueueProcessingRef.current = false;
        setQueueTick((t) => t + 1);
      }
    }, waitMs);

    return () => clearTimeout(timer);
  }, [
    drafts,
    accessToken,
    connectedGmail,
    settings.outreachPaused,
    settings.dailyEmailLimit,
    settings.minDelayMinutes,
    settings.maxDelayMinutes,
    autoQueuePaused,
    sendingDraftId,
    queueTick,
  ]);

  const handleRetryDraft = (draftId: string) => {
    const target = draftsRef.current.find((d) => d.id === draftId);
    const nextDrafts = draftsRef.current.map((d) =>
      d.id === draftId
        ? {
            ...d,
            approvalStatus: 'Pending Approval' as const,
            queuedForAutoSend: false,
            scheduledSendAtMs: undefined,
            scheduledForPKT: undefined,
            errorReason: undefined,
          }
        : d
    );
    draftsRef.current = nextDrafts;
    setDrafts(nextDrafts);
    if (target) {
      setSites((prev) =>
        prev.map((s) =>
          s.id === target.siteId && s.emailStatus === 'Failed'
            ? { ...s, emailStatus: 'Not Started' as const }
            : s
        )
      );
      showToast(
        `Moved ${target.domainName} back to Pending Approval. Review and click Approve to queue again.`
      );
    }
  };

  const applySkipEffectsToSite = (target: OutreachDraft) => {
    const nextSites = sitesRef.current.map((s) => {
      if (s.id !== target.siteId) return s;
      if (target.isNegotiation) {
        const stageNum = target.negotiationStage || 1;
        const restoredStage =
          stageNum === 4
            ? ('Awaiting Final Approval' as const)
            : stageNum === 3
              ? ('Open for Stage 3' as const)
              : stageNum === 2
                ? ('Awaiting Publisher Response' as const)
                : ('None' as const);
        return {
          ...s,
          negotiationStage: restoredStage,
          remarks: `${s.remarks ? `${s.remarks} · ` : ''}${stageNum === 4 ? 'Deal Confirmation' : `Stage ${stageNum} negotiation`} draft skipped`,
        };
      }
      if (
        target.isFollowUp ||
        target.replyMessageId ||
        target.suggestionKind === 'reply' ||
        s.emailStatus === 'Sent'
      ) {
        return {
          ...s,
          remarks: `${s.remarks ? `${s.remarks} · ` : ''}${target.isFollowUp ? `Follow-up #${target.followUpNumber}` : 'Suggested reply'} skipped`,
        };
      }
      return {
        ...s,
        emailStatus: 'Pending Manual Action' as const,
        remarks: `${s.remarks ? `${s.remarks} · ` : ''}Draft skipped by user`,
      };
    });
    sitesRef.current = nextSites;
    setSites(nextSites);
  };

  const handleSkipDraft = async (draftId: string) => {
    const target = draftsRef.current.find((d) => d.id === draftId);
    const nextDrafts = draftsRef.current.map((d) =>
      d.id === draftId
        ? {
            ...d,
            approvalStatus: 'Skipped' as const,
            queuedForAutoSend: false,
            scheduledSendAtMs: undefined,
            scheduledForPKT: undefined,
          }
        : d
    );
    draftsRef.current = nextDrafts;
    setDrafts(nextDrafts);
    if (target) {
      applySkipEffectsToSite(target);
      await addLog('Email Skipped', target.domainName, 'Draft skipped in approval queue.');
    }
  };

  const upsertInboxDraftState = (nextDraft: OutreachDraft): OutreachDraft[] => {
    const exists = draftsRef.current.some((d) => d.id === nextDraft.id);
    const nextList = exists
      ? draftsRef.current.map((d) => (d.id === nextDraft.id ? nextDraft : d))
      : [nextDraft, ...draftsRef.current];
    draftsRef.current = nextList;
    setDrafts(nextList);
    return nextList;
  };

  const handleUpdateInboxDraft = (
    draft: OutreachDraft,
    patch: Partial<OutreachDraft>
  ) => {
    const existing = draftsRef.current.find((d) => d.id === draft.id) || draft;
    upsertInboxDraftState({
      ...existing,
      ...patch,
      isEdited: true,
    });
  };

  const queueDraftForAutoSend = async (
    draft: OutreachDraft,
    sourceLabel: string
  ) => {
    const curDrafts = draftsRef.current;
    const existing = curDrafts.find((d) => d.id === draft.id) || draft;
    if (existing.approvalStatus === 'Sent') {
      showToast(`${existing.domainName} was already sent.`, 'error');
      return;
    }

    const curSettings = settingsRef.current;
    const now = Date.now();
    let latestQueuedMs = 0;
    for (const d of curDrafts) {
      if (
        d.id !== existing.id &&
        d.approvalStatus === 'Approved' &&
        d.queuedForAutoSend
      ) {
        const candidateMs = d.scheduledSendAtMs ?? now;
        if (candidateMs > latestQueuedMs) {
          latestQueuedMs = candidateMs;
        }
      }
    }

    const activeSendAnchor = sendingDraftIdRef.current ? now : 0;
    const anchorMs = Math.max(
      latestQueuedMs,
      activeSendAnchor,
      lastAutoSendAtMsRef.current
    );
    const gapMs =
      anchorMs > 0
        ? computeRandomQueueDelayMs(
            curSettings.minDelayMinutes,
            curSettings.maxDelayMinutes
          )
        : 0;
    const scheduledSendAtMs =
      anchorMs > 0 ? Math.max(now, anchorMs + gapMs) : now;
    const scheduledForPKT = formatPKTDateTime(new Date(scheduledSendAtMs));

    const approvedDraft: OutreachDraft = {
      ...existing,
      approvalStatus: 'Approved',
      queuedForAutoSend: true,
      scheduledSendAtMs,
      scheduledForPKT,
      errorReason: undefined,
    };

    upsertInboxDraftState(approvedDraft);

    const hasToken = Boolean(accessTokenRef.current && connectedGmailRef.current);
    const waitSec = Math.max(0, Math.ceil((scheduledSendAtMs - now) / 1000));

    await addLog(
      'Email Approved',
      approvedDraft.domainName,
      `Approved email (${approvedDraft.subject}) in ${sourceLabel} and added to automatic sending queue (${
        waitSec <= 2 ? 'sending now' : `scheduled ${scheduledForPKT}`
      }).`
    );

    if (!hasToken) {
      showToast(
        `Approved ${approvedDraft.domainName} & queued. Authorize Gmail to start automatic delivery.`
      );
    } else if (curSettings.outreachPaused) {
      showToast(
        `Approved ${approvedDraft.domainName} & queued. Resume outreach in Settings to send automatically.`
      );
    } else if (autoQueuePausedRef.current) {
      showToast(
        `Approved ${approvedDraft.domainName} & added to queue (queue is currently paused).`
      );
    } else if (waitSec <= 2) {
      showToast(
        `Approved ${approvedDraft.domainName} — added to automatic queue and sending via Gmail.`
      );
    } else {
      showToast(
        `Approved ${approvedDraft.domainName} — scheduled in queue for ${scheduledForPKT} (${curSettings.minDelayMinutes}–${curSettings.maxDelayMinutes} min random gap).`
      );
    }
  };

  const handleUnapproveDraft = (draftId: string) => {
    const target = draftsRef.current.find((d) => d.id === draftId);
    if (!target || target.approvalStatus === 'Sent') return;
    const nextDrafts = draftsRef.current.map((d) =>
      d.id === draftId
        ? {
            ...d,
            approvalStatus: 'Pending Approval' as const,
            queuedForAutoSend: false,
            scheduledSendAtMs: undefined,
            scheduledForPKT: undefined,
          }
        : d
    );
    draftsRef.current = nextDrafts;
    setDrafts(nextDrafts);
    showToast(`Removed ${target.domainName} from automatic sending queue.`);
  };

  const handleApproveInboxDraft = async (draft: OutreachDraft) => {
    await queueDraftForAutoSend(draft, 'Inbox & Replies');
  };

  const handleSendInboxDraftNow = async (draft: OutreachDraft) => {
    if (!accessTokenRef.current || !connectedGmailRef.current) {
      await handleSignIn();
      return;
    }
    const existing = draftsRef.current.find((d) => d.id === draft.id) || draft;
    const readyDraft: OutreachDraft = {
      ...existing,
      approvalStatus: 'Approved',
      errorReason: undefined,
    };
    upsertInboxDraftState(readyDraft);
    await handleSendApprovedSingle(readyDraft);
  };

  const handleSkipInboxDraft = async (draft: OutreachDraft) => {
    const existing = draftsRef.current.find((d) => d.id === draft.id) || draft;
    const skippedDraft: OutreachDraft = {
      ...existing,
      approvalStatus: 'Skipped',
      queuedForAutoSend: false,
      scheduledSendAtMs: undefined,
      scheduledForPKT: undefined,
    };
    upsertInboxDraftState(skippedDraft);
    applySkipEffectsToSite(skippedDraft);
    await addLog(
      'Email Skipped',
      skippedDraft.domainName,
      `Skipped suggested response (${skippedDraft.subject}) in Inbox & Replies.`
    );
    showToast(`Skipped suggested response for ${skippedDraft.domainName}.`);
  };

  const handleRestoreInboxDraft = (draftId: string) => {
    const nextList = draftsRef.current.map((d) =>
      d.id === draftId
        ? {
            ...d,
            approvalStatus: 'Pending Approval' as const,
            queuedForAutoSend: false,
            scheduledSendAtMs: undefined,
            scheduledForPKT: undefined,
            errorReason: undefined,
          }
        : d
    );
    draftsRef.current = nextList;
    setDrafts(nextList);
    showToast('Restored suggested response to Pending Approval.');
  };

  const hasExistingStage1Negotiation = (
    site: WebsiteRow,
    currentDrafts: OutreachDraft[]
  ): boolean => {
    if (
      site.negotiationStage &&
      site.negotiationStage !== 'None'
    ) {
      return true;
    }
    return currentDrafts.some(
      (d) =>
        d.isNegotiation &&
        d.negotiationStage === 1 &&
        (d.siteId === site.id ||
          d.domainName.toLowerCase() === site.domainName.toLowerCase()) &&
        d.approvalStatus !== 'Skipped' &&
        d.approvalStatus !== 'Failed'
    );
  };

  const createStage1NegotiationDraft = (site: WebsiteRow): OutreachDraft | null => {
    const curSettings = settingsRef.current;
    const offer = calculateStage1Offer(site.quotedPrice, curSettings);
    if (!offer.valid) return null;
    if (!isValidOutreachEmail(site.contactEmail).valid) return null;

    const email = buildStage1NegotiationEmail(
      offer.formattedOffer,
      curSettings.senderName,
      site.originalEmailSubject,
      {
        templateSubject: curSettings.stage1Subject,
        templateBody: curSettings.stage1Body,
        domainName: site.domainName,
        siteName: site.siteName,
        quotedPrice: site.quotedPrice,
        senderCompany: curSettings.senderCompany,
        senderEmail: connectedGmailRef.current || '',
      }
    );
    return {
      id: `negotiation-s1-${site.id}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      siteId: site.id,
      domainName: site.domainName,
      toEmail: site.contactEmail,
      country: site.country,
      category: site.category,
      language: 'en',
      subject: email.subject,
      body: email.body,
      isFollowUp: false,
      followUpNumber: 0,
      isNegotiation: true,
      negotiationStage: 1,
      negotiationOffer: offer.formattedOffer,
      threadId: site.replyThreadId || site.gmailThreadId || undefined,
      approvalStatus: 'Pending Approval',
      createdAtPKT: formatPKTDateTime(new Date()),
    };
  };

  const handleQueueStage1Negotiation = async (site: WebsiteRow) => {
    if (site.optedOut) {
      showToast(`${site.domainName} has opted out of outreach.`, 'error');
      return;
    }
    if (!site.gmailThreadId && !site.replyThreadId) {
      showToast(
        `${site.domainName}: Original Gmail thread not found — manual review required.`,
        'error'
      );
      return;
    }
    if (hasExistingStage1Negotiation(site, draftsRef.current)) {
      showToast(
        `Stage 1 negotiation already exists or was sent for ${site.domainName}.`,
        'error'
      );
      return;
    }
    const draft = createStage1DraftWithValidation(site);
    if (!draft) return;

    setDrafts((prev) => [draft, ...prev]);
    const nextSites = sitesRef.current.map((s) =>
      s.id === site.id
        ? {
            ...s,
            negotiationOffer: draft.negotiationOffer,
            negotiationStage: 'Stage 1 — Initial Offer Queued' as const,
          }
        : s
    );
    sitesRef.current = nextSites;
    setSites(nextSites);
    await syncSitesIfConnected(nextSites);
    await addLog(
      'Negotiation Queued',
      site.domainName,
      `Queued Stage 1 offer (${draft.negotiationOffer} against quote ${site.quotedPrice}).`
    );
    setActiveTab('outreach');
    showToast(
      `Stage 1 offer (${draft.negotiationOffer}) queued for ${site.domainName}.`
    );
  };

  const createStage1DraftWithValidation = (site: WebsiteRow): OutreachDraft | null => {
    const offer = calculateStage1Offer(site.quotedPrice, settingsRef.current);
    if (!offer.valid) {
      showToast(
        `Cannot calculate Stage 1 offer for ${site.domainName}: invalid or missing quoted price ("${site.quotedPrice}").`,
        'error'
      );
      return null;
    }
    if (!isValidOutreachEmail(site.contactEmail).valid) {
      showToast(
        `Cannot negotiate with ${site.domainName}: missing or invalid contact email.`,
        'error'
      );
      return null;
    }
    if (!site.gmailThreadId && !site.replyThreadId) {
      showToast(
        `Cannot send Stage 1 to ${site.domainName}: original Gmail thread ID is missing (manual review required).`,
        'error'
      );
      return null;
    }
    return createStage1NegotiationDraft(site);
  };

  const handleSendStage1Negotiation = async (site: WebsiteRow) => {
    if (!accessTokenRef.current || !connectedGmailRef.current) {
      await handleSignIn();
      return;
    }
    if (site.optedOut) {
      showToast(`${site.domainName} has opted out.`, 'error');
      return;
    }

    // Check if there is an existing Queued/Pending/Approved Stage 1 draft we can reuse instead of duplicating
    const existingPending = draftsRef.current.find(
      (d) =>
        d.isNegotiation &&
        d.negotiationStage === 1 &&
        (d.siteId === site.id ||
          d.domainName.toLowerCase() === site.domainName.toLowerCase()) &&
        (d.approvalStatus === 'Pending Approval' || d.approvalStatus === 'Approved')
    );

    if (
      site.negotiationStage &&
      site.negotiationStage !== 'None' &&
      site.negotiationStage !== 'Stage 1 — Initial Offer Queued'
    ) {
      showToast(
        `Duplicate prevented: Stage 1 offer was already sent or resolved for ${site.domainName}.`,
        'error'
      );
      return;
    }

    const draftToSend = existingPending || createStage1DraftWithValidation(site);
    if (!draftToSend) return;

    const s1Pct = settingsRef.current.stage1Percent;
    const s1Min = settingsRef.current.stage1MinPrice;
    const s1Calc = calculateStage1Offer(site.quotedPrice, settingsRef.current);
    const s1Label = s1Calc.usedMinimumFloor
      ? `Stage 1 Offer (Min $${s1Min})`
      : `Stage 1 Offer (${s1Pct}%)`;

    setConfirmState({
      open: true,
      title: `Send Stage 1 Negotiation Offer to ${site.domainName}?`,
      description: `Quoted Price: ${site.quotedPrice} → ${s1Label}: ${draftToSend.negotiationOffer}. Reply will be sent in the original Gmail thread from ${connectedGmailRef.current} to ${draftToSend.toEmail}.`,
      details: [
        `Thread Reply Subject: ${draftToSend.subject}`,
        `${s1Label}: ${draftToSend.negotiationOffer}`,
        draftToSend.body,
      ],
      confirmLabel: `Send ${draftToSend.negotiationOffer} Offer`,
      tone: 'primary',
      onConfirm: async () => {
        setConfirmState((s) => ({ ...s, open: false }));
        if (!existingPending) {
          setDrafts((prev) => [draftToSend, ...prev]);
          draftsRef.current = [draftToSend, ...draftsRef.current];
        }
        await executeSingleDraftSend(draftToSend);
      },
    });
  };

  const handleRunAutoStage1All = async () => {
    const curPricing = settingsRef.current;
    const candidates = sitesRef.current.filter((s) => {
      if (s.optedOut) return false;
      if (s.negotiationStage && s.negotiationStage !== 'None') return false;
      if (!s.quotedPrice.trim()) return false;
      if (!s.gmailThreadId && !s.replyThreadId) return false;
      if (!calculateStage1Offer(s.quotedPrice, curPricing).valid) return false;
      if (!isValidOutreachEmail(s.contactEmail).valid) return false;
      if (hasExistingStage1Negotiation(s, draftsRef.current)) return false;
      return true;
    });

    if (candidates.length === 0) {
      showToast(
        'No eligible quoted sites pending Stage 1 draft preparation (already prepared, missing thread, or missing quote/email).'
      );
      return;
    }

    const prepared = candidates
      .map((s) => ({ site: s, draft: createStage1NegotiationDraft(s) }))
      .filter((item): item is { site: WebsiteRow; draft: OutreachDraft } =>
        Boolean(item.draft)
      );

    if (prepared.length === 0) return;

    const preparedDrafts = prepared.map((p) => p.draft);
    const preparedMap = new Map(prepared.map((p) => [p.site.id, p.draft]));
    const nextDrafts = [...preparedDrafts, ...draftsRef.current];
    draftsRef.current = nextDrafts;
    setDrafts(nextDrafts);

    const nextSites = sitesRef.current.map((s) => {
      const d = preparedMap.get(s.id);
      if (!d) return s;
      return {
        ...s,
        negotiationOffer: d.negotiationOffer || s.negotiationOffer,
        negotiationStage: 'Stage 1 — Initial Offer Queued' as const,
        negotiationOutcome: 'In Progress' as const,
      };
    });
    sitesRef.current = nextSites;
    setSites(nextSites);
    await syncSitesIfConnected(nextSites);
    await addLog(
      'Negotiation Queued',
      '',
      `Prepared ${prepared.length} Stage 1 draft(s) for manual approval (nothing sent automatically).`
    );
    showToast(
      `Prepared ${prepared.length} Stage 1 draft(s) for review. Review & click Send Now per email.`
    );
  };

  const isStage2EligibleStage = (site: WebsiteRow): boolean => {
    const stage = site.negotiationStage;
    if (site.negotiationStage2SentAtPKT) return false;
    if (
      site.negotiationOutcome === 'Accepted' ||
      Boolean(site.finalPrice) ||
      stage === 'Accepted' ||
      stage === 'Awaiting Final Approval' ||
      stage === 'Deal Confirmation Queued' ||
      stage === 'Deal Confirmed' ||
      stage === 'Negotiation Rejected'
    ) {
      return false;
    }
    return (
      stage === 'Awaiting Publisher Response' ||
      stage === 'Counteroffer Received' ||
      stage === 'Stage 1 — Response Received'
    );
  };

  const hasExistingStage2Negotiation = (
    site: WebsiteRow,
    currentDrafts: OutreachDraft[]
  ): boolean => {
    if (
      site.negotiationStage2SentAtPKT ||
      site.negotiationStage === 'Stage 2 — Second Offer Queued' ||
      site.negotiationStage === 'Stage 2 — Offer Sent (35%)' ||
      site.negotiationStage === 'Stage 2 — Second Offer Sent (35%)' ||
      site.negotiationStage === 'Stage 3 — Best Rate Queued' ||
      site.negotiationStage === 'Stage 3 — Best Rate Requested' ||
      site.negotiationStage === 'Deal Confirmation Queued' ||
      site.negotiationStage === 'Deal Confirmed' ||
      site.negotiationStage === 'Negotiation Rejected' ||
      site.negotiationStage === 'Manual Review Required' ||
      site.negotiationStage === 'Accepted' ||
      site.negotiationStage === 'Open for Stage 3' ||
      site.negotiationStage === 'Awaiting Final Approval' ||
      site.negotiationStage === 'Negotiation Completed' ||
      site.negotiationStage === 'Not Completed' ||
      site.negotiationStage === 'Finalized'
    ) {
      return true;
    }
    return currentDrafts.some(
      (d) =>
        d.isNegotiation &&
        d.negotiationStage === 2 &&
        (d.siteId === site.id ||
          d.domainName.toLowerCase() === site.domainName.toLowerCase()) &&
        d.approvalStatus !== 'Skipped' &&
        d.approvalStatus !== 'Failed'
    );
  };

  const createStage2NegotiationDraft = (site: WebsiteRow): OutreachDraft | null => {
    const curSettings = settingsRef.current;
    const offer = calculateStage2Offer(site.quotedPrice, curSettings);
    if (!offer.valid) return null;
    if (!isValidOutreachEmail(site.contactEmail).valid) return null;

    const email = buildStage2NegotiationEmail(
      offer.formattedOffer,
      curSettings.senderName,
      site.originalEmailSubject,
      {
        templateSubject: curSettings.stage2Subject,
        templateBody: curSettings.stage2Body,
        domainName: site.domainName,
        siteName: site.siteName,
        quotedPrice: site.quotedPrice,
        stage1Offer: site.negotiationOffer,
        senderCompany: curSettings.senderCompany,
        senderEmail: connectedGmailRef.current || '',
      }
    );
    return {
      id: `negotiation-s2-${site.id}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      siteId: site.id,
      domainName: site.domainName,
      toEmail: site.contactEmail,
      country: site.country,
      category: site.category,
      language: 'en',
      subject: email.subject,
      body: email.body,
      isFollowUp: false,
      followUpNumber: 0,
      isNegotiation: true,
      negotiationStage: 2,
      negotiationOffer: offer.formattedOffer,
      threadId: site.replyThreadId || site.gmailThreadId || undefined,
      approvalStatus: 'Pending Approval',
      createdAtPKT: formatPKTDateTime(new Date()),
    };
  };

  const createStage2DraftWithValidation = (site: WebsiteRow): OutreachDraft | null => {
    const offer = calculateStage2Offer(site.quotedPrice, settingsRef.current);
    if (!offer.valid) {
      showToast(
        `Cannot calculate Stage 2 offer for ${site.domainName}: missing or invalid original quote ("${site.quotedPrice}").`,
        'error'
      );
      return null;
    }
    if (!isValidOutreachEmail(site.contactEmail).valid) {
      showToast(
        `Cannot send Stage 2 offer to ${site.domainName}: missing or invalid contact email.`,
        'error'
      );
      return null;
    }
    if (!site.gmailThreadId && !site.replyThreadId) {
      showToast(
        `Cannot send Stage 2 to ${site.domainName}: original Gmail thread ID is missing (manual review required).`,
        'error'
      );
      return null;
    }
    return createStage2NegotiationDraft(site);
  };

  const handleQueueStage2Negotiation = async (site: WebsiteRow) => {
    if (site.optedOut) {
      showToast(`${site.domainName} has opted out of outreach.`, 'error');
      return;
    }
    if (
      site.negotiationStage === 'Accepted' ||
      site.negotiationStage === 'Deal Confirmed' ||
      site.negotiationStage === 'Awaiting Final Approval' ||
      site.negotiationOutcome === 'Accepted' ||
      site.negotiationOutcome === 'Deal Confirmed' ||
      site.negotiationOutcome === 'Negotiation Completed'
    ) {
      showToast(
        `Stage 1 offer was already accepted by ${site.domainName}; Stage 2 is not needed.`,
        'error'
      );
      return;
    }
    if (hasExistingStage2Negotiation(site, draftsRef.current)) {
      showToast(
        `Stage 2 negotiation already queued, sent, or completed for ${site.domainName}.`,
        'error'
      );
      return;
    }
    const draft = createStage2DraftWithValidation(site);
    if (!draft) return;

    setDrafts((prev) => [draft, ...prev]);
    const nextSites = sitesRef.current.map((s) =>
      s.id === site.id
        ? {
            ...s,
            negotiationStage2Offer: draft.negotiationOffer,
            negotiationStage: 'Stage 2 — Second Offer Queued' as const,
            negotiationOutcome: 'In Progress' as const,
          }
        : s
    );
    sitesRef.current = nextSites;
    setSites(nextSites);
    await syncSitesIfConnected(nextSites);
    await addLog(
      'Negotiation Queued',
      site.domainName,
      `Queued Stage 2 offer (${draft.negotiationOffer} against original quote ${site.quotedPrice}).`
    );
    setActiveTab('outreach');
    showToast(
      `Stage 2 offer (${draft.negotiationOffer}) queued for ${site.domainName}.`
    );
  };

  const handleSendStage2Negotiation = async (site: WebsiteRow) => {
    if (!accessTokenRef.current || !connectedGmailRef.current) {
      await handleSignIn();
      return;
    }
    if (site.optedOut) {
      showToast(`${site.domainName} has opted out.`, 'error');
      return;
    }
    if (
      site.negotiationStage === 'Accepted' ||
      site.negotiationStage === 'Deal Confirmed' ||
      site.negotiationStage === 'Awaiting Final Approval' ||
      site.negotiationOutcome === 'Accepted' ||
      site.negotiationOutcome === 'Deal Confirmed' ||
      site.negotiationOutcome === 'Negotiation Completed'
    ) {
      showToast(
        `Stage 1 offer was already accepted by ${site.domainName}; Stage 2 cannot be sent.`,
        'error'
      );
      return;
    }

    const existingPending = draftsRef.current.find(
      (d) =>
        d.isNegotiation &&
        d.negotiationStage === 2 &&
        (d.siteId === site.id ||
          d.domainName.toLowerCase() === site.domainName.toLowerCase()) &&
        (d.approvalStatus === 'Pending Approval' || d.approvalStatus === 'Approved')
    );

    if (
      site.negotiationStage2SentAtPKT ||
      site.negotiationStage === 'Stage 2 — Offer Sent (35%)' ||
      site.negotiationStage === 'Stage 2 — Second Offer Sent (35%)' ||
      site.negotiationStage === 'Open for Stage 3' ||
      site.negotiationStage === 'Stage 3 — Best Rate Requested' ||
      draftsRef.current.some(
        (d) =>
          d.isNegotiation &&
          d.negotiationStage === 2 &&
          (d.siteId === site.id ||
            d.domainName.toLowerCase() === site.domainName.toLowerCase()) &&
          d.approvalStatus === 'Sent'
      )
    ) {
      showToast(
        `Duplicate prevented: Stage 2 offer was already sent to ${site.domainName}.`,
        'error'
      );
      return;
    }

    const draftToSend = existingPending || createStage2DraftWithValidation(site);
    if (!draftToSend) return;

    const curPricing = settingsRef.current;
    const s2Calc = calculateStage2Offer(site.quotedPrice, curPricing);
    const s2Label = s2Calc.usedMinimumFloor
      ? `Stage 2 Offer (Stage 1 + $${curPricing.stage2Increment})`
      : `Stage 2 Offer (${curPricing.stage2Percent}%)`;

    setConfirmState({
      open: true,
      title: `Send Stage 2 Negotiation Offer to ${site.domainName}?`,
      description: `Original Quote: ${site.quotedPrice} → ${s2Label}: ${draftToSend.negotiationOffer}. Reply will be sent in the original Gmail thread from ${connectedGmailRef.current} to ${draftToSend.toEmail}.`,
      details: [
        `Thread Reply Subject: ${draftToSend.subject}`,
        `${s2Label}: ${draftToSend.negotiationOffer}`,
        site.publisherCounteroffer
          ? `Publisher Counteroffer: ${site.publisherCounteroffer}`
          : '',
        draftToSend.body,
      ].filter(Boolean),
      confirmLabel: `Send ${draftToSend.negotiationOffer} Stage 2 Offer`,
      tone: 'primary',
      onConfirm: async () => {
        setConfirmState((s) => ({ ...s, open: false }));
        if (!existingPending) {
          setDrafts((prev) => [draftToSend, ...prev]);
          draftsRef.current = [draftToSend, ...draftsRef.current];
        }
        await executeSingleDraftSend(draftToSend);
      },
    });
  };

  const handleRunAutoStage2All = async () => {
    const curPricing = settingsRef.current;
    const candidates = sitesRef.current.filter((s) => {
      if (s.optedOut) return false;
      if (!isStage2EligibleStage(s)) return false;
      if (!s.quotedPrice.trim()) return false;
      if (!s.gmailThreadId && !s.replyThreadId) return false;
      if (!calculateStage2Offer(s.quotedPrice, curPricing).valid) return false;
      if (!isValidOutreachEmail(s.contactEmail).valid) return false;
      if (hasExistingStage2Negotiation(s, draftsRef.current)) return false;
      return true;
    });

    if (candidates.length === 0) {
      showToast(
        `No eligible sites awaiting Stage 2 (${curPricing.stage2Percent}%) draft preparation.`
      );
      return;
    }

    const prepared = candidates
      .map((s) => ({ site: s, draft: createStage2NegotiationDraft(s) }))
      .filter((item): item is { site: WebsiteRow; draft: OutreachDraft } =>
        Boolean(item.draft)
      );

    if (prepared.length === 0) return;

    const preparedDrafts = prepared.map((p) => p.draft);
    const preparedMap = new Map(prepared.map((p) => [p.site.id, p.draft]));
    const nextDrafts = [...preparedDrafts, ...draftsRef.current];
    draftsRef.current = nextDrafts;
    setDrafts(nextDrafts);

    const nextSites = sitesRef.current.map((s) => {
      const d = preparedMap.get(s.id);
      if (!d) return s;
      return {
        ...s,
        negotiationStage2Offer: d.negotiationOffer || s.negotiationStage2Offer,
        negotiationStage: 'Stage 2 — Second Offer Queued' as const,
        negotiationOutcome: 'In Progress' as const,
      };
    });
    sitesRef.current = nextSites;
    setSites(nextSites);
    await syncSitesIfConnected(nextSites);
    await addLog(
      'Negotiation Queued',
      '',
      `Prepared ${prepared.length} Stage 2 draft(s) for manual approval (nothing sent automatically).`
    );
    showToast(
      `Prepared ${prepared.length} Stage 2 draft(s) for review. Review & click Send Now per email.`
    );
  };

  const isStage3EligibleStage = (site: WebsiteRow): boolean => {
    const stage = site.negotiationStage;
    if (site.negotiationStage3SentAtPKT) return false;
    if (
      site.negotiationOutcome === 'Accepted' ||
      Boolean(site.finalPrice) ||
      stage === 'Accepted' ||
      stage === 'Deal Confirmed' ||
      stage === 'Awaiting Final Approval' ||
      stage === 'Deal Confirmation Queued' ||
      stage === 'Negotiation Rejected'
    ) {
      return false;
    }
    return (
      stage === 'Open for Stage 3' ||
      (Boolean(site.negotiationStage2SentAtPKT) &&
        (stage === 'Awaiting Publisher Response' || stage === 'Counteroffer Received'))
    );
  };

  const hasExistingStage3Negotiation = (
    site: WebsiteRow,
    currentDrafts: OutreachDraft[]
  ): boolean => {
    if (
      site.negotiationStage3SentAtPKT ||
      site.negotiationStage === 'Stage 3 — Best Rate Queued' ||
      site.negotiationStage === 'Stage 3 — Best Rate Requested' ||
      site.negotiationStage === 'Deal Confirmation Queued' ||
      site.negotiationStage === 'Deal Confirmed' ||
      site.negotiationStage === 'Negotiation Rejected' ||
      site.negotiationStage === 'Accepted' ||
      site.negotiationStage === 'Awaiting Final Approval' ||
      site.negotiationStage === 'Negotiation Completed' ||
      site.negotiationStage === 'Finalized'
    ) {
      return true;
    }
    return currentDrafts.some(
      (d) =>
        d.isNegotiation &&
        d.negotiationStage === 3 &&
        (d.siteId === site.id ||
          d.domainName.toLowerCase() === site.domainName.toLowerCase()) &&
        d.approvalStatus !== 'Skipped' &&
        d.approvalStatus !== 'Failed'
    );
  };

  const createStage3NegotiationDraft = (site: WebsiteRow): OutreachDraft | null => {
    if (!isValidOutreachEmail(site.contactEmail).valid) return null;
    const curSettings = settingsRef.current;
    const email = buildStage3NegotiationEmail(
      curSettings.senderName,
      site.originalEmailSubject,
      {
        templateSubject: curSettings.stage3Subject,
        templateBody: curSettings.stage3Body,
        domainName: site.domainName,
        siteName: site.siteName,
        quotedPrice: site.quotedPrice,
        stage1Offer: site.negotiationOffer,
        stage2Offer: site.negotiationStage2Offer,
        senderCompany: curSettings.senderCompany,
        senderEmail: connectedGmailRef.current || '',
      }
    );
    return {
      id: `negotiation-s3-${site.id}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      siteId: site.id,
      domainName: site.domainName,
      toEmail: site.contactEmail,
      country: site.country,
      category: site.category,
      language: 'en',
      subject: email.subject,
      body: email.body,
      isFollowUp: false,
      followUpNumber: 0,
      isNegotiation: true,
      negotiationStage: 3,
      negotiationOffer: 'Best Discounted Rate',
      threadId: site.replyThreadId || site.gmailThreadId || undefined,
      approvalStatus: 'Pending Approval',
      createdAtPKT: formatPKTDateTime(new Date()),
    };
  };

  const createStage3DraftWithValidation = (site: WebsiteRow): OutreachDraft | null => {
    if (!isValidOutreachEmail(site.contactEmail).valid) {
      showToast(
        `Cannot request Stage 3 best rate from ${site.domainName}: missing or invalid contact email.`,
        'error'
      );
      return null;
    }
    if (!site.gmailThreadId && !site.replyThreadId) {
      showToast(
        `Cannot send Stage 3 to ${site.domainName}: original Gmail thread ID is missing (manual review required).`,
        'error'
      );
      return null;
    }
    return createStage3NegotiationDraft(site);
  };

  const handleQueueStage3Negotiation = async (site: WebsiteRow) => {
    if (site.optedOut) {
      showToast(`${site.domainName} has opted out of outreach.`, 'error');
      return;
    }
    if (
      site.negotiationStage === 'Accepted' ||
      site.negotiationStage === 'Deal Confirmed' ||
      site.negotiationStage === 'Awaiting Final Approval'
    ) {
      showToast(
        `Offer was already accepted for ${site.domainName}; Stage 3 is not needed.`,
        'error'
      );
      return;
    }
    if (hasExistingStage3Negotiation(site, draftsRef.current)) {
      showToast(
        `Stage 3 best-rate request was already queued, sent, or resolved for ${site.domainName}.`,
        'error'
      );
      return;
    }
    const draft = createStage3DraftWithValidation(site);
    if (!draft) return;

    setDrafts((prev) => [draft, ...prev]);
    const nextSites = sitesRef.current.map((s) =>
      s.id === site.id
        ? {
            ...s,
            negotiationStage: 'Stage 3 — Best Rate Queued' as const,
            negotiationOutcome: 'In Progress' as const,
          }
        : s
    );
    sitesRef.current = nextSites;
    setSites(nextSites);
    await syncSitesIfConnected(nextSites);
    await addLog(
      'Negotiation Queued',
      site.domainName,
      `Queued Stage 3 request asking for best discounted rate.`
    );
    setActiveTab('outreach');
    showToast(`Stage 3 best-rate request queued for ${site.domainName}.`);
  };

  const handleSendStage3Negotiation = async (site: WebsiteRow) => {
    if (!accessTokenRef.current || !connectedGmailRef.current) {
      await handleSignIn();
      return;
    }
    if (site.optedOut) {
      showToast(`${site.domainName} has opted out.`, 'error');
      return;
    }
    if (
      site.negotiationStage === 'Accepted' ||
      site.negotiationStage === 'Deal Confirmed' ||
      site.negotiationStage === 'Awaiting Final Approval'
    ) {
      showToast(
        `Offer already accepted for ${site.domainName}; Stage 3 cannot be sent.`,
        'error'
      );
      return;
    }

    const existingPending = draftsRef.current.find(
      (d) =>
        d.isNegotiation &&
        d.negotiationStage === 3 &&
        (d.siteId === site.id ||
          d.domainName.toLowerCase() === site.domainName.toLowerCase()) &&
        (d.approvalStatus === 'Pending Approval' || d.approvalStatus === 'Approved')
    );

    if (
      site.negotiationStage3SentAtPKT ||
      site.negotiationStage === 'Stage 3 — Best Rate Requested' ||
      draftsRef.current.some(
        (d) =>
          d.isNegotiation &&
          d.negotiationStage === 3 &&
          (d.siteId === site.id ||
            d.domainName.toLowerCase() === site.domainName.toLowerCase()) &&
          d.approvalStatus === 'Sent'
      )
    ) {
      showToast(
        `Duplicate prevented: Stage 3 best-rate request was already sent to ${site.domainName}.`,
        'error'
      );
      return;
    }

    const draftToSend = existingPending || createStage3DraftWithValidation(site);
    if (!draftToSend) return;

    setConfirmState({
      open: true,
      title: `Send Stage 3 Best Discounted Rate Request to ${site.domainName}?`,
      description: `Asks the publisher for their best discounted rate inside the existing Gmail thread without increasing the offer to a fixed percentage.`,
      details: [
        `Thread Reply Subject: ${draftToSend.subject}`,
        site.publisherCounteroffer
          ? `Last Counteroffer: ${site.publisherCounteroffer}`
          : '',
        draftToSend.body,
      ].filter(Boolean),
      confirmLabel: 'Send Stage 3 Request',
      tone: 'primary',
      onConfirm: async () => {
        setConfirmState((s) => ({ ...s, open: false }));
        if (!existingPending) {
          setDrafts((prev) => [draftToSend, ...prev]);
          draftsRef.current = [draftToSend, ...draftsRef.current];
        }
        await executeSingleDraftSend(draftToSend);
      },
    });
  };

  const handleRunAutoStage3All = async () => {
    const candidates = sitesRef.current.filter((s) => {
      if (s.optedOut) return false;
      if (!isStage3EligibleStage(s)) return false;
      if (!s.gmailThreadId && !s.replyThreadId) return false;
      if (!isValidOutreachEmail(s.contactEmail).valid) return false;
      if (hasExistingStage3Negotiation(s, draftsRef.current)) return false;
      return true;
    });

    if (candidates.length === 0) {
      showToast('No eligible sites awaiting Stage 3 best-rate draft preparation.');
      return;
    }

    const prepared = candidates
      .map((s) => ({ site: s, draft: createStage3NegotiationDraft(s) }))
      .filter((item): item is { site: WebsiteRow; draft: OutreachDraft } =>
        Boolean(item.draft)
      );

    if (prepared.length === 0) return;

    const preparedDrafts = prepared.map((p) => p.draft);
    const preparedSet = new Set(prepared.map((p) => p.site.id));
    const nextDrafts = [...preparedDrafts, ...draftsRef.current];
    draftsRef.current = nextDrafts;
    setDrafts(nextDrafts);

    const nextSites = sitesRef.current.map((s) =>
      preparedSet.has(s.id)
        ? {
            ...s,
            negotiationStage: 'Stage 3 — Best Rate Queued' as const,
            negotiationOutcome: 'In Progress' as const,
          }
        : s
    );
    sitesRef.current = nextSites;
    setSites(nextSites);
    await syncSitesIfConnected(nextSites);
    await addLog(
      'Negotiation Queued',
      '',
      `Prepared ${prepared.length} Stage 3 best-rate draft(s) for manual approval (nothing sent automatically).`
    );
    showToast(
      `Prepared ${prepared.length} Stage 3 draft(s) for review. Review & click Send Now per email.`
    );
  };

  const hasExistingDealConfirmation = (
    site: WebsiteRow,
    currentDrafts: OutreachDraft[]
  ): boolean => {
    if (
      site.dealConfirmedAtPKT ||
      site.negotiationStage === 'Deal Confirmation Queued' ||
      site.negotiationStage === 'Deal Confirmed' ||
      site.negotiationStage === 'Finalized'
    ) {
      return true;
    }
    return currentDrafts.some(
      (d) =>
        d.isNegotiation &&
        d.negotiationStage === 4 &&
        (d.siteId === site.id ||
          d.domainName.toLowerCase() === site.domainName.toLowerCase()) &&
        d.approvalStatus !== 'Skipped' &&
        d.approvalStatus !== 'Failed'
    );
  };

  const createDealConfirmationDraft = (
    site: WebsiteRow,
    dealPrice: string,
    replyMessageId?: string
  ): OutreachDraft | null => {
    const cleanPrice = (dealPrice || '').trim();
    if (!cleanPrice || parseNegotiationAmount(cleanPrice) === null) return null;
    if (!isValidOutreachEmail(site.contactEmail).valid) return null;

    const curSettings = settingsRef.current;
    const email = buildDealConfirmationEmail(
      cleanPrice,
      site.domainName,
      curSettings.senderName,
      site.originalEmailSubject,
      {
        templateSubject: curSettings.dealConfirmationSubject,
        templateBody: curSettings.dealConfirmationBody,
        domainName: site.domainName,
        siteName: site.siteName,
        quotedPrice: site.quotedPrice,
        stage1Offer: site.negotiationOffer,
        stage2Offer: site.negotiationStage2Offer,
        senderCompany: curSettings.senderCompany,
        senderEmail: connectedGmailRef.current || '',
      }
    );
    return {
      id: `negotiation-s4-${site.id}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      siteId: site.id,
      domainName: site.domainName,
      toEmail: site.contactEmail,
      country: site.country,
      category: site.category,
      language: 'en',
      subject: email.subject,
      body: email.body,
      isFollowUp: false,
      followUpNumber: 0,
      isNegotiation: true,
      negotiationStage: 4,
      negotiationOffer: cleanPrice,
      dealPrice: cleanPrice,
      threadId: site.replyThreadId || site.gmailThreadId || undefined,
      ...(replyMessageId ? { replyMessageId } : {}),
      suggestionKind: 'negotiation',
      approvalStatus: 'Pending Approval',
      createdAtPKT: formatPKTDateTime(new Date()),
    };
  };

  const handleQueueDealConfirmation = async (
    site: WebsiteRow,
    customDealPrice?: string
  ) => {
    if (site.optedOut) {
      showToast(`${site.domainName} has opted out of outreach.`, 'error');
      return;
    }
    if (hasExistingDealConfirmation(site, draftsRef.current)) {
      showToast(`Deal Confirmation already queued or sent for ${site.domainName}.`, 'error');
      return;
    }
    const resolvedPrice = (
      customDealPrice ||
      site.finalPrice ||
      site.negotiationStage3Rate ||
      site.publisherCounteroffer ||
      ''
    ).trim();
    if (!resolvedPrice || parseNegotiationAmount(resolvedPrice) === null) {
      showToast(
        `Cannot queue Deal Confirmation for ${site.domainName}: no mutually agreed Deal Price specified.`,
        'error'
      );
      return;
    }
    if (!site.gmailThreadId && !site.replyThreadId) {
      showToast(
        `Cannot send Deal Confirmation to ${site.domainName}: original Gmail thread ID missing (manual review required).`,
        'error'
      );
      return;
    }
    const draft = createDealConfirmationDraft(site, resolvedPrice);
    if (!draft) return;

    setDrafts((prev) => [draft, ...prev]);
    const nextSites = sitesRef.current.map((s) =>
      s.id === site.id
        ? {
            ...s,
            finalPrice: resolvedPrice,
            negotiationStage: 'Deal Confirmation Queued' as const,
          }
        : s
    );
    sitesRef.current = nextSites;
    setSites(nextSites);
    await syncSitesIfConnected(nextSites);
    await addLog(
      'Negotiation Queued',
      site.domainName,
      `Queued Deal Confirmation at ${resolvedPrice} (Do-follow, PayPal/Payoneer).`
    );
    setActiveTab('outreach');
    showToast(`Deal Confirmation (${resolvedPrice}) queued for ${site.domainName}.`);
  };

  const handleSendDealConfirmation = async (
    site: WebsiteRow,
    customDealPrice?: string
  ) => {
    if (!accessTokenRef.current || !connectedGmailRef.current) {
      await handleSignIn();
      return;
    }
    if (site.optedOut) {
      showToast(`${site.domainName} has opted out.`, 'error');
      return;
    }
    if (
      site.dealConfirmedAtPKT ||
      site.negotiationStage === 'Deal Confirmed' ||
      draftsRef.current.some(
        (d) =>
          d.isNegotiation &&
          d.negotiationStage === 4 &&
          (d.siteId === site.id ||
            d.domainName.toLowerCase() === site.domainName.toLowerCase()) &&
          d.approvalStatus === 'Sent'
      )
    ) {
      showToast(
        `Duplicate prevented: Deal Confirmation already sent to ${site.domainName}.`,
        'error'
      );
      return;
    }

    const resolvedPrice = (
      customDealPrice ||
      site.finalPrice ||
      site.negotiationStage3Rate ||
      site.publisherCounteroffer ||
      ''
    ).trim();
    if (!resolvedPrice || parseNegotiationAmount(resolvedPrice) === null) {
      showToast(
        `Specify or approve an agreed Deal Price before sending Deal Confirmation to ${site.domainName}.`,
        'error'
      );
      return;
    }
    if (!site.gmailThreadId && !site.replyThreadId) {
      showToast(
        `Cannot send Deal Confirmation to ${site.domainName}: original Gmail thread ID missing (manual review required).`,
        'error'
      );
      return;
    }

    const existingPending = draftsRef.current.find(
      (d) =>
        d.isNegotiation &&
        d.negotiationStage === 4 &&
        (d.siteId === site.id ||
          d.domainName.toLowerCase() === site.domainName.toLowerCase()) &&
        (d.approvalStatus === 'Pending Approval' || d.approvalStatus === 'Approved')
    );

    const draftToSend =
      existingPending || createDealConfirmationDraft(site, resolvedPrice);
    if (!draftToSend) return;

    setConfirmState({
      open: true,
      title: `Confirm Deal & Send Confirmation Email to ${site.domainName}?`,
      description: `Agreed Deal Price: ${resolvedPrice} (Original Quote: ${site.quotedPrice || 'N/A'}). Confirms do-follow backlink on ${site.domainName}, PayPal/Payoneer payment on live link, and requests a sample post + WhatsApp in the existing Gmail thread.`,
      details: [
        `Thread Reply Subject: ${draftToSend.subject}`,
        `Mutually Agreed Price: ${resolvedPrice}`,
        draftToSend.body,
      ],
      confirmLabel: `Confirm Deal (${resolvedPrice}) & Send`,
      tone: 'primary',
      onConfirm: async () => {
        setConfirmState((s) => ({ ...s, open: false }));
        if (!existingPending) {
          setDrafts((prev) => [draftToSend, ...prev]);
          draftsRef.current = [draftToSend, ...draftsRef.current];
        }
        await executeSingleDraftSend(draftToSend);
      },
    });
  };

  const handleRunAutoDealConfirmationAll = async () => {
    const candidates = sitesRef.current.filter((s) => {
      if (s.optedOut || s.dealConfirmedAtPKT) return false;
      const st = s.negotiationStage;
      if (st === 'Deal Confirmed' || st === 'Spreadsheet Archived' || st === 'Negotiation Rejected') {
        return false;
      }
      const isAcceptedState =
        st === 'Awaiting Final Approval' ||
        st === 'Accepted' ||
        st === 'Deal Confirmation Queued' ||
        s.negotiationOutcome === 'Accepted';
      if (!isAcceptedState) return false;
      const agreedPrice = (
        s.finalPrice ||
        s.negotiationStage2Offer ||
        s.negotiationOffer ||
        ''
      ).trim();
      if (!agreedPrice || parseNegotiationAmount(agreedPrice) === null) return false;
      if (!s.gmailThreadId && !s.replyThreadId) return false;
      if (!isValidOutreachEmail(s.contactEmail).valid) return false;
      const alreadyPrepared = draftsRef.current.some(
        (d) =>
          d.isNegotiation &&
          d.negotiationStage === 4 &&
          (d.siteId === s.id || d.domainName.toLowerCase() === s.domainName.toLowerCase()) &&
          d.approvalStatus !== 'Skipped' &&
          d.approvalStatus !== 'Failed'
      );
      return !alreadyPrepared;
    });

    if (candidates.length === 0) {
      showToast('No accepted deals awaiting Deal Confirmation draft preparation.');
      return;
    }

    const prepared = candidates
      .map((s) => {
        const agreedPrice = (
          s.finalPrice ||
          s.negotiationStage2Offer ||
          s.negotiationOffer ||
          ''
        ).trim();
        const draft = createDealConfirmationDraft(s, agreedPrice);
        return draft ? { site: s, draft } : null;
      })
      .filter((item): item is { site: WebsiteRow; draft: OutreachDraft } => Boolean(item));

    if (prepared.length === 0) return;

    const preparedDrafts = prepared.map((p) => p.draft);
    const preparedMap = new Map(prepared.map((p) => [p.site.id, p.draft]));
    const nextDrafts = [...preparedDrafts, ...draftsRef.current];
    draftsRef.current = nextDrafts;
    setDrafts(nextDrafts);

    const nextSites = sitesRef.current.map((s) => {
      const d = preparedMap.get(s.id);
      if (!d) return s;
      return {
        ...s,
        finalPrice: d.dealPrice || s.finalPrice,
        negotiationStage: 'Deal Confirmation Queued' as const,
        dealStatus: 'Deal Confirmation Queued',
      };
    });
    sitesRef.current = nextSites;
    setSites(nextSites);
    await syncSitesIfConnected(nextSites);
    await addLog(
      'Negotiation Queued',
      '',
      `Prepared ${prepared.length} Deal Confirmation draft(s) for manual approval (nothing sent automatically).`
    );
    showToast(
      `Prepared ${prepared.length} Deal Confirmation draft(s) for review. Review & click Send Now per email.`
    );
  };

  const handleMarkNegotiationRejected = async (site: WebsiteRow) => {
    const nowPKT = formatPKTDateTime(new Date());
    const nextSites = sitesRef.current.map((s) =>
      s.id === site.id
        ? {
            ...s,
            negotiationStage: 'Negotiation Rejected' as const,
            negotiationOutcome: 'Negotiation Rejected' as const,
            dealStatus: 'Negotiation Rejected',
            finalPrice: '',
            remarks: `${s.remarks ? `${s.remarks} · ` : ''}Negotiation rejected on ${nowPKT}`,
          }
        : s
    );
    sitesRef.current = nextSites;
    setSites(nextSites);
    await syncSitesIfConnected(nextSites);
    await addLog(
      'Negotiation Reply',
      site.domainName,
      'Marked negotiation as Negotiation Rejected.'
    );
    showToast(`Marked ${site.domainName} as Negotiation Rejected.`);
  };

  const handleArchiveVerifiedDeal = async (site: WebsiteRow) => {
    const token = accessTokenRef.current;
    const cfg = sheetConfigRef.current;
    if (!token) {
      await handleSignIn();
      return;
    }
    if (!cfg.spreadsheetId) {
      setImportOpen(true);
      showToast('Connect a Google Sheet first to verify & archive this deal.', 'error');
      return;
    }

    const res = await verifyAndArchiveDealInSpreadsheet(
      token,
      cfg.spreadsheetId,
      cfg,
      site,
      sitesRef.current
    );
    if (res.verified) {
      const nowPKT = formatPKTDateTime(new Date());
      const nextSites = sitesRef.current.map((s) =>
        s.id === site.id
          ? {
              ...s,
              negotiationStage: 'Spreadsheet Archived' as const,
              negotiationOutcome: 'Spreadsheet Archived' as const,
              dealStatus: 'Spreadsheet Archived',
              spreadsheetVerifiedAtPKT: nowPKT,
              spreadsheetSyncError: '',
              remarks: `${s.remarks ? `${s.remarks} · ` : ''}Verified & archived in Google Sheets on ${nowPKT}`,
            }
          : s
      );
      sitesRef.current = nextSites;
      setSites(nextSites);
      await addLog(
        'Deal Archived',
        site.domainName,
        `Verified deal in Final Results & Outreach Master in Google Sheets and removed ${site.domainName} from active negotiations.`
      );
      showToast(
        `${site.domainName} verified in Google Sheets and removed from active negotiations.`
      );
    } else {
      const nextSites = sitesRef.current.map((s) =>
        s.id === site.id
          ? {
              ...s,
              spreadsheetSyncError:
                res.error || 'Spreadsheet verification failed.',
            }
          : s
      );
      sitesRef.current = nextSites;
      setSites(nextSites);
      showToast(
        `Spreadsheet verification failed for ${site.domainName}: ${res.error}`,
        'error'
      );
    }
  };

  const handleSyncReplies = async () => {
    if (!accessToken || !connectedGmail) {
      await handleSignIn();
      return;
    }

    const sentSites = sites.filter(
      (s) => s.emailStatus === 'Sent' || Boolean(s.gmailThreadId)
    );
    if (sentSites.length === 0) {
      showToast('No sent emails or Gmail threads to check yet.');
      return;
    }

    const appendMatchedSecondaryEmail = (
      site: WebsiteRow,
      rawFromEmail: string,
      isBounceMsg: boolean
    ): string => {
      if (isBounceMsg) return site.secondaryEmails || '';
      const addr = extractEmailAddress(rawFromEmail).trim().toLowerCase();
      if (!addr || !isValidOutreachEmail(addr).valid) {
        return site.secondaryEmails || '';
      }
      const primary = extractEmailAddress(site.contactEmail).trim().toLowerCase();
      if (addr === primary) return site.secondaryEmails || '';
      const existing = (site.secondaryEmails || '')
        .split(/[,;\n]+/)
        .map((x) => extractEmailAddress(x).trim().toLowerCase())
        .filter(Boolean);
      if (existing.includes(addr)) return site.secondaryEmails || '';
      return [...existing, addr].join(', ');
    };

    setIsSyncingReplies(true);
    try {
      const rawReplies = await fetchThreadReplies(
        accessToken,
        connectedGmail,
        sentSites
      );

      const classifiedItems: GmailReplyItem[] = [];
      let nextSites = [...sitesRef.current];
      const existingRepliesByMsgId = new Map(
        replies.map((r) => [r.messageId, r])
      );
      const stage1EligibleFromSync = new Set<string>();
      const stage2EligibleFromSync = new Set<string>();
      const stage3EligibleFromSync = new Set<string>();
      const dealConfirmEligibleFromSync = new Set<string>();
      const dealConfirmReplyMsgIds = new Map<string, string>();
      const dealConfirmPricesFromSync = new Map<string, string>();
      const replyRateInquiryItems: Array<{ reply: GmailReplyItem; site: WebsiteRow }> = [];
      const syncReplyMsgIds = new Map<string, string>();
      let manualReviewFlaggedCount = 0;

      let geminiClassifyError = '';
      for (const raw of rawReplies) {
        const targetSite = nextSites.find((s) => s.id === raw.siteId);
        const isAlreadyProcessedMessage =
          Boolean(targetSite?.lastIncomingMessageId) &&
          targetSite?.lastIncomingMessageId === raw.messageId;

        if (isAlreadyProcessedMessage) {
          if (
            (raw.allMessages &&
              raw.allMessages.length > 0 &&
              (!targetSite?.emailHistory ||
                targetSite.emailHistory.length < raw.allMessages.length)) ||
            (raw.threadId && raw.threadId !== targetSite?.replyThreadId)
          ) {
            const threadEntries: EmailHistoryEntry[] = (raw.allMessages || []).map((m) => ({
              id: m.messageId,
              direction: m.direction,
              stageLabel: detectStageLabelFromEmail(
                m.direction,
                m.bodyText,
                m.subject,
                settingsRef.current
              ),
              fromEmail: m.fromEmail,
              toEmail: m.toEmail,
              subject: m.subject,
              body: m.bodyText,
              timestampPKT: m.receivedAtPKT,
              threadId: m.threadId || raw.threadId,
            }));
            const incomingTextEntries = (raw.allMessages || [])
              .filter((m) => m.direction === 'Incoming')
              .map(
                (m) =>
                  `[${m.receivedAtPKT}] From: ${m.fromEmail} | Subject: ${m.subject}\n${m.bodyText}`
              );
            nextSites = nextSites.map((s) => {
              if (s.id !== raw.siteId) return s;
              const mergedHistory = mergeEmailHistory(s.emailHistory, threadEntries);
              const firstOutgoing = threadEntries.find((e) => e.direction === 'Outgoing');
              const prevResp = s.publisherResponsesHistory || [];
              const nextResponses = [...prevResp];
              for (const respText of incomingTextEntries) {
                if (!nextResponses.some((x) => x.trim() === respText.trim())) {
                  nextResponses.push(respText);
                }
              }
              const updatedRow: WebsiteRow = {
                ...s,
                replyThreadId: raw.threadId || s.replyThreadId,
                secondaryEmails: appendMatchedSecondaryEmail(
                  s,
                  raw.fromEmail,
                  s.replyStatus === 'Bounced'
                ),
                originalEmailSubject:
                  s.originalEmailSubject || firstOutgoing?.subject || raw.subject || undefined,
                initialEmailBody: s.initialEmailBody || firstOutgoing?.body || '',
                emailHistory: mergedHistory,
                publisherResponsesHistory: nextResponses,
              };
              return {
                ...updatedRow,
                dealStatus: computeDealStatus(updatedRow),
              };
            });
          }

          const prevItem = existingRepliesByMsgId.get(raw.messageId);
          if (prevItem) {
            classifiedItems.push({
              ...prevItem,
              matchType: prevItem.matchType || raw.matchType,
            });
          } else {
            const offerCheck = calculateStage1Offer(
              targetSite?.quotedPrice || '',
              settingsRef.current
            );
            classifiedItems.push({
              ...raw,
              classification:
                targetSite?.replyStatus === 'Replied — Price Quoted'
                  ? 'Price Quoted'
                  : targetSite?.replyStatus === 'Replied — Declined'
                    ? 'Declined'
                    : targetSite?.replyStatus === 'Bounced'
                      ? 'Bounced'
                      : 'Interested',
              extractedPrice: targetSite?.quotedPrice || '',
              extractedTerms: targetSite?.termsOffered || '',
              numericPrice: offerCheck.numericQuote,
            });
          }
          continue;
        }

        const curStage = targetSite?.negotiationStage || 'None';
        const isPostAcceptanceOrTerminal =
          targetSite?.negotiationOutcome === 'Accepted' ||
          Boolean(targetSite?.dealConfirmedAtPKT) ||
          curStage === 'Accepted' ||
          curStage === 'Awaiting Final Approval' ||
          curStage === 'Deal Confirmation Queued' ||
          curStage === 'Deal Confirmed' ||
          curStage === 'Spreadsheet Archived' ||
          curStage === 'Negotiation Rejected' ||
          curStage === 'Finalized';

        const isResponseToStage3 =
          !isPostAcceptanceOrTerminal &&
          (curStage === 'Stage 3 — Best Rate Requested' ||
            curStage === 'Stage 3 Sent' ||
            (Boolean(targetSite?.negotiationStage3SentAtPKT) &&
              (curStage === 'Awaiting Publisher Response' ||
                curStage === 'Manual Review Required')));
        const isResponseToStage2 =
          !isPostAcceptanceOrTerminal &&
          !isResponseToStage3 &&
          (curStage === 'Stage 2 — Offer Sent (35%)' ||
            curStage === 'Stage 2 — Second Offer Sent (35%)' ||
            curStage === 'Stage 2 Sent' ||
            (Boolean(targetSite?.negotiationStage2SentAtPKT) &&
              !targetSite?.negotiationStage3SentAtPKT &&
              (curStage === 'Awaiting Publisher Response' ||
                curStage === 'Counteroffer Received')));
        const isResponseToStage1 =
          !isPostAcceptanceOrTerminal &&
          !isResponseToStage3 &&
          !isResponseToStage2 &&
          (curStage === 'Stage 1 — Offer Sent' ||
            curStage === 'Stage 1 — Offer Sent (20%)' ||
            curStage === 'Stage 1 — Initial Offer Sent (20%)' ||
            curStage === 'Stage 1 Sent' ||
            (Boolean(targetSite?.negotiationSentAtPKT) &&
              !targetSite?.negotiationStage2SentAtPKT &&
              !targetSite?.negotiationStage3SentAtPKT &&
              (curStage === 'Awaiting Publisher Response' ||
                curStage === 'Counteroffer Received')));

        const curPricing = settingsRef.current;
        const negotiationContext =
          isResponseToStage1 && targetSite
            ? {
                stage: 1 as const,
                quotedPrice: targetSite.quotedPrice,
                offerSent:
                  targetSite.negotiationOffer ||
                  calculateStage1Offer(targetSite.quotedPrice, curPricing).formattedOffer,
              }
            : isResponseToStage2 && targetSite
              ? {
                  stage: 2 as const,
                  quotedPrice: targetSite.quotedPrice,
                  offerSent:
                    targetSite.negotiationStage2Offer ||
                    calculateStage2Offer(targetSite.quotedPrice, curPricing).formattedOffer,
                }
              : isResponseToStage3 && targetSite
                ? {
                    stage: 3 as const,
                    quotedPrice: targetSite.quotedPrice,
                    offerSent:
                      targetSite.negotiationStage2Offer ||
                      calculateStage2Offer(targetSite.quotedPrice, curPricing).formattedOffer,
                  }
                : undefined;

        const res = await fetch('/api/replies/classify', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify({
            domainName: raw.domainName,
            fromEmail: raw.fromEmail,
            subject: raw.subject,
            bodyText: raw.bodyText,
            model: curPricing.geminiModel || 'gemini-4-hydrogen',
            negotiationContext,
          }),
        });

        let classification: GmailReplyItem['classification'] = 'Interested';
        let extractedPrice = '';
        let extractedTerms = '';
        let detectedLanguage: string | undefined;
        let translatedSubjectEn: string | undefined;
        let translatedBodyEn: string | undefined;
        let replyAnalysisSummary: string | undefined;
        let modelCounterEligible: boolean | undefined;
        let modelCounterHoldReason: string | undefined;
        let modelRequiresManualReview: boolean | undefined;
        let modelManualReviewReason: string | undefined;
        let modelIsUncertain: boolean | undefined;
        let modelHasQuestionsOrUnrelatedInfo: boolean | undefined;
        let modelAgreesToTerms: boolean | undefined;
        let modelRecommendedNextStage: GmailReplyItem['recommendedNextStage'];
        let negotiationDecision:
          | 'Accepted'
          | 'Counteroffer'
          | 'Too Low / Better Offer Requested'
          | 'Rejected Offer'
          | 'Hard Declined'
          | 'Other' = 'Other';

        const parsedReply = await tryParseJsonObject<{
          classification?: GmailReplyItem['classification'];
          extractedPrice?: string;
          extractedTerms?: string;
          detectedLanguage?: string;
          translatedSubjectEn?: string;
          translatedBodyEn?: string;
          replyAnalysisSummary?: string;
          counterofferAutoAcceptEligible?: boolean;
          counterofferHoldReason?: string;
          isUncertain?: boolean;
          requiresManualReview?: boolean;
          manualReviewReason?: string;
          hasQuestionsOrUnrelatedInfo?: boolean;
          agreesToTerms?: boolean;
          recommendedNextStage?: GmailReplyItem['recommendedNextStage'];
          negotiationDecision?:
            | 'Accepted'
            | 'Counteroffer'
            | 'Too Low / Better Offer Requested'
            | 'Rejected Offer'
            | 'Hard Declined'
            | 'Other';
          error?: string;
        }>(res);

        const replyData = parsedReply.data;
        if (res.ok && replyData?.classification) {
          classification = replyData.classification;
          const data = replyData;
          extractedPrice = data.extractedPrice || '';
          extractedTerms = data.extractedTerms || '';
          detectedLanguage = data.detectedLanguage;
          translatedSubjectEn = data.translatedSubjectEn;
          translatedBodyEn = data.translatedBodyEn;
          replyAnalysisSummary = data.replyAnalysisSummary;
          modelCounterEligible = data.counterofferAutoAcceptEligible;
          modelCounterHoldReason = data.counterofferHoldReason;
          modelRequiresManualReview = data.requiresManualReview;
          modelManualReviewReason = data.manualReviewReason;
          modelIsUncertain = data.isUncertain;
          modelHasQuestionsOrUnrelatedInfo = data.hasQuestionsOrUnrelatedInfo;
          modelAgreesToTerms = data.agreesToTerms;
          modelRecommendedNextStage = data.recommendedNextStage;
          if (data.negotiationDecision) {
            negotiationDecision = data.negotiationDecision;
          }
        } else {
          if (!geminiClassifyError) {
            geminiClassifyError = parsedReply.isHtml
              ? buildHtmlResponseError(res.status, 'Gemini reply analysis').message
              : parsedReply.data?.error ||
                (res.ok
                  ? 'Gemini reply analysis returned an invalid non-JSON response.'
                  : `Gemini reply analysis returned HTTP ${res.status}.`);
          }
          const fallbackClassified = classifyEmailReplyDeterministically({
            fromEmail: raw.fromEmail,
            subject: raw.subject,
            bodyText: raw.bodyText,
            negotiationContext,
          });
          classification = fallbackClassified.classification;
          extractedPrice = fallbackClassified.extractedPrice;
          extractedTerms = fallbackClassified.extractedTerms;
          if (fallbackClassified.negotiationDecision) {
            negotiationDecision = fallbackClassified.negotiationDecision;
          }
        }

        // Automatically translate non-English incoming replies if classify omitted the translation
        if (
          detectedLanguage &&
          detectedLanguage.toLowerCase() !== 'english' &&
          !translatedBodyEn
        ) {
          try {
            const trRes = await fetch('/api/replies/translate', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                domainName: raw.domainName,
                subject: raw.subject,
                bodyText: raw.bodyText,
                model: curPricing.geminiModel || 'gemini-4-hydrogen',
              }),
            });
            const trParsed = await tryParseJsonObject<{
              detectedLanguage?: string;
              translatedSubjectEn?: string;
              translatedBodyEn?: string;
              analysisSummaryEn?: string;
            }>(trRes);
            if (trRes.ok && trParsed.data?.translatedBodyEn) {
              translatedBodyEn = trParsed.data.translatedBodyEn.trim();
              translatedSubjectEn =
                trParsed.data.translatedSubjectEn?.trim() || translatedSubjectEn;
              replyAnalysisSummary =
                replyAnalysisSummary || trParsed.data.analysisSummaryEn;
            }
          } catch {
            // Preserve original message if fallback translate fails
          }
        }

        const isNonEnglish =
          Boolean(detectedLanguage) && detectedLanguage!.toLowerCase() !== 'english';
        const cleanTranslatedSubject = isNonEnglish ? (translatedSubjectEn || '').trim() : '';
        const cleanTranslatedBody = isNonEnglish ? (translatedBodyEn || '').trim() : '';
        const englishSubject = cleanTranslatedSubject || raw.subject;
        const englishBody = cleanTranslatedBody || raw.bodyText;

        const respondingToStage: 0 | 1 | 2 | 3 = isResponseToStage3
          ? 3
          : isResponseToStage2
            ? 2
            : isResponseToStage1
              ? 1
              : 0;

        const transition = evaluateNegotiationReplyTransition({
          respondingToStage,
          site: targetSite,
          subject: englishSubject,
          bodyText: englishBody,
          classification,
          negotiationDecision,
          extractedPrice,
          extractedTerms,
          receivedAtPKT: raw.receivedAtPKT,
          settings: curPricing,
          modelCounterEligible,
          modelCounterHoldReason,
          modelRequiresManualReview,
          modelManualReviewReason,
          modelIsUncertain,
        });

        const parsedOffer = calculateStage1Offer(extractedPrice, curPricing);
        const derivedRecommendedStage: GmailReplyItem['recommendedNextStage'] =
          transition.action === 'queue_deal_confirmation'
            ? 'deal_confirmation'
            : transition.action === 'queue_stage_3'
              ? 'stage_3'
              : transition.action === 'queue_stage_2'
                ? 'stage_2'
                : transition.action === 'queue_stage_1'
                  ? 'stage_1'
                  : transition.action === 'queue_reply_rates'
                    ? 'reply_rates'
                    : transition.action === 'manual_review'
                      ? 'manual_review'
                      : transition.action === 'hard_declined'
                        ? 'none'
                        : modelRecommendedNextStage;

        const classifiedReplyItem: GmailReplyItem = {
          ...raw,
          classification,
          extractedPrice,
          extractedTerms,
          detectedLanguage,
          translatedSubjectEn: cleanTranslatedSubject || undefined,
          translatedBodyEn: cleanTranslatedBody || undefined,
          replyAnalysisSummary,
          numericPrice: parsedOffer.numericQuote,
          negotiationDecision,
          isUncertain: Boolean(transition.requiresManualReview || modelIsUncertain),
          requiresManualReview: transition.requiresManualReview,
          manualReviewReason:
            transition.manualReviewReason || modelManualReviewReason || undefined,
          hasQuestionsOrUnrelatedInfo: modelHasQuestionsOrUnrelatedInfo,
          agreesToTerms: modelAgreesToTerms,
          recommendedNextStage: derivedRecommendedStage,
        };
        classifiedItems.push(classifiedReplyItem);

        const mappedStatus: ReplyStatus =
          classification === 'Price Quoted'
            ? 'Replied — Price Quoted'
            : classification === 'Declined'
              ? 'Replied — Declined'
              : classification === 'Bounced'
                ? 'Bounced'
                : classification === 'Out-of-Office'
                  ? 'No Reply'
                  : 'Replied — Interested';

        const cleanSummary = englishBody.replace(/\s+/g, ' ').trim().slice(0, 260);
        const responseSummary = extractedPrice
          ? `${extractedPrice} — ${cleanSummary}`
          : cleanSummary;

        if (!isPostAcceptanceOrTerminal) {
          if (transition.action === 'queue_deal_confirmation') {
            dealConfirmEligibleFromSync.add(raw.siteId);
            dealConfirmReplyMsgIds.set(raw.siteId, raw.messageId);
            if (transition.finalPrice) {
              dealConfirmPricesFromSync.set(raw.siteId, transition.finalPrice);
            }
            stage2EligibleFromSync.delete(raw.siteId);
            stage3EligibleFromSync.delete(raw.siteId);

            // Skip obsolete unsent Stage 1/2/3 drafts so Deal Confirmation takes over cleanly
            const cleanedDrafts = draftsRef.current.map((d) =>
              d.siteId === raw.siteId &&
              d.isNegotiation &&
              d.negotiationStage !== 4 &&
              d.approvalStatus !== 'Sent' &&
              d.approvalStatus !== 'Skipped'
                ? { ...d, approvalStatus: 'Skipped' as const }
                : d
            );
            draftsRef.current = cleanedDrafts;
            setDrafts(cleanedDrafts);
          } else if (transition.action === 'queue_stage_1') {
            stage1EligibleFromSync.add(raw.siteId);
            syncReplyMsgIds.set(raw.siteId, raw.messageId);
          } else if (transition.action === 'queue_stage_2') {
            stage2EligibleFromSync.add(raw.siteId);
            syncReplyMsgIds.set(raw.siteId, raw.messageId);
          } else if (transition.action === 'queue_stage_3') {
            stage3EligibleFromSync.add(raw.siteId);
            syncReplyMsgIds.set(raw.siteId, raw.messageId);
          } else if (transition.action === 'manual_review') {
            manualReviewFlaggedCount++;
          }

          nextSites = nextSites.map((s) => {
            if (s.id !== raw.siteId) return s;
            const quoteToUse =
              respondingToStage === 0 ? extractedPrice || s.quotedPrice : s.quotedPrice;
            return {
              ...s,
              language: 'en',
              replyStatus: transition.optedOut ? ('Replied — Declined' as const) : mappedStatus,
              originalEmailSubject: s.originalEmailSubject || raw.subject || undefined,
              quotedPrice: quoteToUse,
              negotiationOffer: transition.stage1Offer || s.negotiationOffer || '',
              negotiationStage2Offer:
                transition.stage2Offer || s.negotiationStage2Offer || '',
              negotiationStage3Rate:
                transition.stage3Rate || s.negotiationStage3Rate,
              publisherCounteroffer:
                transition.publisherCounteroffer || s.publisherCounteroffer,
              finalPrice:
                transition.action === 'queue_deal_confirmation'
                  ? transition.finalPrice
                  : transition.finalPrice || '',
              negotiationStage: transition.nextStage,
              negotiationOutcome: transition.nextOutcome ?? s.negotiationOutcome,
              negotiationResponse: responseSummary,
              termsOffered: extractedTerms || s.termsOffered,
              optedOut: transition.optedOut ?? s.optedOut,
              lastIncomingMessageId: raw.messageId,
              lastReplyDate: raw.receivedAtPKT,
              nextFollowUpDate: mappedStatus === 'No Reply' ? s.nextFollowUpDate : '',
              remarks: `${s.remarks ? `${s.remarks} · ` : ''}${transition.remarkNote}`,
            };
          });

          if (transition.action === 'queue_reply_rates') {
            const updatedSiteForReply = nextSites.find((s) => s.id === raw.siteId);
            if (updatedSiteForReply) {
              replyRateInquiryItems.push({
                reply: classifiedReplyItem,
                site: updatedSiteForReply,
              });
            }
          }

          await addLog('Negotiation Reply', raw.domainName, transition.logMessage);
        }

        // Backfill complete email thread history (storing original message AND English translation cleanly)
        const threadEntries: EmailHistoryEntry[] = (raw.allMessages || []).map((m) => {
          const isMatchedIncoming = m.messageId === raw.messageId;
          return {
            id: m.messageId,
            direction: m.direction,
            stageLabel: detectStageLabelFromEmail(
              m.direction,
              m.bodyText,
              m.subject,
              curPricing
            ),
            fromEmail: m.fromEmail,
            toEmail: m.toEmail,
            subject: m.subject,
            body: m.bodyText,
            ...(isMatchedIncoming && detectedLanguage ? { detectedLanguage } : {}),
            ...(isMatchedIncoming && cleanTranslatedSubject
              ? { translatedSubject: cleanTranslatedSubject }
              : {}),
            ...(isMatchedIncoming && cleanTranslatedBody
              ? { translatedBody: cleanTranslatedBody }
              : {}),
            timestampPKT: m.receivedAtPKT,
            threadId: m.threadId || raw.threadId,
            extractedPrice:
              isMatchedIncoming && extractedPrice ? extractedPrice : undefined,
          };
        });

        const incomingTextEntries = (raw.allMessages || [])
          .filter((m) => m.direction === 'Incoming')
          .map((m) => {
            const isMatched = m.messageId === raw.messageId;
            const bodyToRecord =
              isMatched && cleanTranslatedBody ? cleanTranslatedBody : m.bodyText;
            const subjToRecord =
              isMatched && cleanTranslatedSubject ? cleanTranslatedSubject : m.subject;
            return `[${m.receivedAtPKT}] From: ${m.fromEmail} | Subject: ${subjToRecord}\n${bodyToRecord}`;
          });

        nextSites = nextSites.map((s) => {
          if (s.id !== raw.siteId) return s;
          const mergedHistory =
            threadEntries.length > 0
              ? mergeEmailHistory(s.emailHistory, threadEntries)
              : s.emailHistory;
          const firstOutgoing = threadEntries.find(
            (e) => e.direction === 'Outgoing'
          );
          const prevResp = s.publisherResponsesHistory || [];
          const nextResponses = [...prevResp];
          for (const respText of incomingTextEntries) {
            if (!nextResponses.some((x) => x.trim() === respText.trim())) {
              nextResponses.push(respText);
            }
          }
          const prevCounters = s.publisherCounteroffersHistory || [];
          const nextCounters =
            extractedPrice && !prevCounters.includes(extractedPrice)
              ? [...prevCounters, extractedPrice]
              : prevCounters;

          const updatedSite: WebsiteRow = {
            ...s,
            language: 'en',
            replyThreadId: raw.threadId || s.replyThreadId,
            secondaryEmails: appendMatchedSecondaryEmail(
              s,
              raw.fromEmail,
              classification === 'Bounced'
            ),
            originalEmailSubject:
              s.originalEmailSubject || firstOutgoing?.subject || raw.subject || undefined,
            initialEmailBody: s.initialEmailBody || firstOutgoing?.body || '',
            emailHistory: mergedHistory,
            publisherResponsesHistory: nextResponses,
            publisherCounteroffersHistory: nextCounters,
          };

          return {
            ...updatedSite,
            dealStatus: computeDealStatus(updatedSite),
          };
        });
      }

      // Check bounce rate threshold (> 5%)
      const totalSent = nextSites.filter((s) => s.emailStatus === 'Sent').length;
      const totalBounced = nextSites.filter((s) => s.replyStatus === 'Bounced').length;
      const bounceRate = totalSent > 0 ? (totalBounced / totalSent) * 100 : 0;

      if (bounceRate > settings.bounceRateThresholdPercent && !settings.outreachPaused) {
        const reason = `Bounce rate reached ${bounceRate.toFixed(1)}% (${totalBounced}/${totalSent}), exceeding ${settings.bounceRateThresholdPercent}% limit.`;
        setSettings((prev) => ({
          ...prev,
          outreachPaused: true,
          pauseReason: reason,
        }));
        await addLog('Compliance Pause', '', reason);
      }

      setReplies(classifiedItems);
      sitesRef.current = nextSites;
      setSites(nextSites);
      await syncSitesIfConnected(nextSites);
      await addLog(
        'Reply Synced',
        '',
        `Checked ${sentSites.length} thread(s); found ${classifiedItems.length} reply/bounce message(s).`
      );

      // Prepare pending drafts for user review ONLY (NEVER auto-send any email)
      const preparedDrafts: OutreachDraft[] = [];
      let preparedStage1 = 0;
      let preparedStage2 = 0;
      let preparedStage3 = 0;
      let preparedDealConfirm = 0;
      let preparedReply = 0;

      const curDraftsSnapshot = [...draftsRef.current];
      const hasNonSkippedStageDraft = (siteId: string, domainName: string, stageNum: 1 | 2 | 3 | 4) =>
        [...preparedDrafts, ...curDraftsSnapshot].some(
          (d) =>
            d.isNegotiation &&
            d.negotiationStage === stageNum &&
            (d.siteId === siteId || d.domainName.toLowerCase() === domainName.toLowerCase()) &&
            d.approvalStatus !== 'Skipped' &&
            d.approvalStatus !== 'Failed'
        );

      for (const siteId of stage1EligibleFromSync) {
        const site = nextSites.find((s) => s.id === siteId);
        if (!site || site.optedOut || hasNonSkippedStageDraft(site.id, site.domainName, 1)) {
          continue;
        }
        const draft = createStage1NegotiationDraft(site);
        if (!draft) continue;
        draft.replyMessageId = syncReplyMsgIds.get(siteId);
        draft.suggestionKind = 'negotiation';
        preparedDrafts.push(draft);
        preparedStage1++;
      }

      for (const siteId of stage2EligibleFromSync) {
        const site = nextSites.find((s) => s.id === siteId);
        if (!site || site.optedOut || hasNonSkippedStageDraft(site.id, site.domainName, 2)) {
          continue;
        }
        const draft = createStage2NegotiationDraft(site);
        if (!draft) continue;
        draft.replyMessageId = syncReplyMsgIds.get(siteId);
        draft.suggestionKind = 'negotiation';
        preparedDrafts.push(draft);
        preparedStage2++;
      }

      for (const siteId of stage3EligibleFromSync) {
        const site = nextSites.find((s) => s.id === siteId);
        if (!site || site.optedOut || hasNonSkippedStageDraft(site.id, site.domainName, 3)) {
          continue;
        }
        const draft = createStage3NegotiationDraft(site);
        if (!draft) continue;
        draft.replyMessageId = syncReplyMsgIds.get(siteId);
        draft.suggestionKind = 'negotiation';
        preparedDrafts.push(draft);
        preparedStage3++;
      }

      for (const siteId of dealConfirmEligibleFromSync) {
        const site = nextSites.find((s) => s.id === siteId);
        if (!site || site.optedOut || hasNonSkippedStageDraft(site.id, site.domainName, 4)) {
          continue;
        }
        const resolvedDealPrice =
          dealConfirmPricesFromSync.get(siteId) ||
          site.finalPrice ||
          site.negotiationStage2Offer ||
          site.negotiationOffer ||
          '';
        const draft = createDealConfirmationDraft(
          site,
          resolvedDealPrice,
          dealConfirmReplyMsgIds.get(siteId)
        );
        if (!draft) continue;
        preparedDrafts.push(draft);
        preparedDealConfirm++;
      }

      for (const { reply, site } of replyRateInquiryItems) {
        if (site.optedOut) continue;
        const alreadyHasReply = [...preparedDrafts, ...curDraftsSnapshot].some(
          (d) =>
            (d.replyMessageId && d.replyMessageId === reply.messageId) ||
            (d.siteId === site.id &&
              d.suggestionKind === 'reply' &&
              d.approvalStatus !== 'Skipped' &&
              d.approvalStatus !== 'Failed')
        );
        if (alreadyHasReply) continue;
        const draft = buildSuggestedInboxReplyDraft(
          reply,
          site,
          settingsRef.current,
          connectedGmailRef.current || ''
        );
        if (draft) {
          preparedDrafts.push(draft);
          preparedReply++;
        }
      }

      if (preparedDrafts.length > 0) {
        const nextAllDrafts = [...preparedDrafts, ...draftsRef.current];
        draftsRef.current = nextAllDrafts;
        setDrafts(nextAllDrafts);
      }

      const totalPrepared =
        preparedStage1 + preparedStage2 + preparedStage3 + preparedDealConfirm + preparedReply;

      if (geminiClassifyError) {
        showToast(
          `Synced ${classifiedItems.length} reply message(s), but Gemini classification failed: ${geminiClassifyError}`,
          'error'
        );
      } else if (totalPrepared > 0 || manualReviewFlaggedCount > 0) {
        const parts: string[] = [];
        if (preparedStage1 > 0) parts.push(`${preparedStage1} Stage 1`);
        if (preparedStage2 > 0) parts.push(`${preparedStage2} Stage 2`);
        if (preparedStage3 > 0) parts.push(`${preparedStage3} Stage 3`);
        if (preparedDealConfirm > 0) {
          parts.push(`${preparedDealConfirm} Deal Confirmation`);
        }
        if (preparedReply > 0) parts.push(`${preparedReply} Rate Inquiry`);
        const preparedSummary =
          parts.length > 0
            ? `prepared ${totalPrepared} draft(s) for review (${parts.join(', ')})`
            : '';
        const reviewSummary =
          manualReviewFlaggedCount > 0
            ? `${manualReviewFlaggedCount} flagged for manual review`
            : '';
        const suffix = [preparedSummary, reviewSummary].filter(Boolean).join('; ');
        showToast(
          `Synced ${classifiedItems.length} reply message(s) — ${suffix}. Manual approval required before sending.`
        );
      } else {
        showToast(
          `Synced ${classifiedItems.length} thread reply/bounce message(s).`
        );
      }
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Reply sync failed.',
        'error'
      );
    } finally {
      setIsSyncingReplies(false);
    }
  };

  const handleTranslateReplyToEnglish = async (reply: GmailReplyItem) => {
    setTranslatingReplyId(reply.messageId);
    try {
      const res = await fetch('/api/replies/translate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          domainName: reply.domainName,
          subject: reply.subject,
          bodyText: reply.bodyText,
          model: settingsRef.current.geminiModel || 'gemini-4-hydrogen',
        }),
      });
      const data = await parseJsonResponse<{
        detectedLanguage?: string;
        translatedSubjectEn?: string;
        translatedBodyEn?: string;
        analysisSummaryEn?: string;
      }>(res, `Reply translation for ${reply.domainName}`);
      if (!data.translatedBodyEn) {
        throw new Error(`Reply translation failed (${res.status}): empty translation returned.`);
      }
      const cleanSubj =
        data.translatedSubjectEn &&
        data.translatedSubjectEn.trim() &&
        data.translatedSubjectEn.trim().toLowerCase() !==
          reply.subject.trim().toLowerCase()
          ? data.translatedSubjectEn.trim()
          : '';
      const cleanBody = data.translatedBodyEn.trim();
      const detectedLang = data.detectedLanguage || reply.detectedLanguage;

      setReplies((prev) =>
        prev.map((item) =>
          item.messageId === reply.messageId
            ? {
                ...item,
                detectedLanguage: detectedLang,
                translatedSubjectEn: cleanSubj || item.translatedSubjectEn,
                translatedBodyEn: cleanBody,
                replyAnalysisSummary:
                  data.analysisSummaryEn || item.replyAnalysisSummary,
              }
            : item
        )
      );
      setSites((prev) =>
        prev.map((s) =>
          s.id !== reply.siteId || !s.emailHistory
            ? s
            : {
                ...s,
                emailHistory: s.emailHistory.map((h) =>
                  h.id === reply.messageId
                    ? {
                        ...h,
                        detectedLanguage: detectedLang || h.detectedLanguage,
                        translatedSubject: cleanSubj || h.translatedSubject,
                        translatedBody: cleanBody,
                      }
                    : h
                ),
              }
        )
      );
      showToast(
        `Translated ${reply.domainName} reply${
          data.detectedLanguage ? ` from ${data.detectedLanguage}` : ''
        } into English.`
      );
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Reply translation failed.',
        'error'
      );
    } finally {
      setTranslatingReplyId((cur) => (cur === reply.messageId ? null : cur));
    }
  };

  const handleQueueFollowUp = (site: WebsiteRow, followUpNumber: number) => {
    if (!connectedGmail) {
      showToast('Connect your Gmail account first.', 'error');
      return;
    }
    const text = buildFollowUpDraftText(
      site,
      followUpNumber,
      settings,
      connectedGmail
    );
    const draft: OutreachDraft = {
      id: `followup-${site.id}-${followUpNumber}-${Date.now()}`,
      siteId: site.id,
      domainName: site.domainName,
      toEmail: site.contactEmail,
      country: site.country,
      category: site.category,
      language: 'en',
      subject: text.subject,
      body: text.body,
      isFollowUp: true,
      followUpNumber,
      threadId: site.replyThreadId || site.gmailThreadId || undefined,
      approvalStatus: 'Pending Approval',
      createdAtPKT: formatPKTDateTime(new Date()),
    };
    setDrafts((prev) => [draft, ...prev]);
    setActiveTab('outreach');
    showToast(`Follow-up #${followUpNumber} queued for ${site.domainName} approval.`);
  };

  const handleWriteReportToSheet = () => {
    if (!accessToken || !sheetConfig.spreadsheetId) {
      setImportOpen(true);
      return;
    }
    const report = computeFinalReport(sites, originalRows);
    setConfirmState({
      open: true,
      title: 'Write Final Report to Google Sheet?',
      description: `This will update the "${sheetConfig.finalReportTabName}" tab in "${sheetConfig.spreadsheetTitle}" with current metrics timestamped in Asia/Karachi (PKT).`,
      confirmLabel: 'Write Final Report',
      tone: 'primary',
      onConfirm: async () => {
        setConfirmState((s) => ({ ...s, open: false }));
        setWritingReport(true);
        try {
          await writeFinalReportTab(
            accessToken,
            sheetConfig.spreadsheetId,
            sheetConfig.finalReportTabName,
            report
          );
          await addLog(
            'Report Written',
            '',
            `Wrote Final Report tab to "${sheetConfig.spreadsheetTitle}".`
          );
          showToast('Final Report written to Google Sheet.');
        } catch (err) {
          showToast(
            err instanceof Error ? err.message : 'Failed to write Final Report tab.',
            'error'
          );
        } finally {
          setWritingReport(false);
        }
      },
    });
  };

  const daily = getDailyStatsPKT(sites, activityLog);
  const pendingApprovalCount = drafts.filter(
    (d) =>
      d.approvalStatus === 'Draft' ||
      d.approvalStatus === 'Pending Approval'
  ).length;

  const navItems: Array<{ id: NavTab; label: string; icon: React.ReactNode }> = [
    { id: 'dashboard', label: 'Dashboard', icon: <LayoutDashboard className="h-4 w-4" /> },
    { id: 'websites', label: 'Websites Table', icon: <Globe className="h-4 w-4" /> },
    { id: 'research', label: 'Research Queue', icon: <FileSpreadsheet className="h-4 w-4" /> },
    { id: 'outreach', label: 'Email Outreach', icon: <Mail className="h-4 w-4" /> },
    { id: 'inbox', label: 'Inbox & Replies', icon: <Inbox className="h-4 w-4" /> },
    { id: 'report', label: 'Final Report', icon: <BarChart3 className="h-4 w-4" /> },
    { id: 'settings', label: 'Settings', icon: <Settings className="h-4 w-4" /> },
  ];

  const activeNavLabel = navItems.find((n) => n.id === activeTab)?.label || 'Dashboard';

  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      {/* Desktop Sidebar */}
      <aside className="hidden w-64 shrink-0 flex-col border-r border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 lg:flex">
        <div className="flex h-16 items-center border-b border-slate-200 px-6 dark:border-slate-800">
          <span className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap dark:text-slate-100">
            OutreachDesk
          </span>
        </div>

        <nav className="flex-1 space-y-1 p-3">
          {navItems.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`flex w-full items-center justify-between rounded-md px-3 py-2.5 text-sm font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800/70 dark:hover:text-slate-100'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  {item.icon}
                  <span>{item.label}</span>
                </span>
                {item.id === 'outreach' && pendingApprovalCount > 0 && (
                  <span className="font-mono-tabular text-xs font-semibold text-blue-700 dark:text-blue-300">
                    {pendingApprovalCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="border-t border-slate-200 p-4 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
          <p className="font-medium text-slate-700 dark:text-slate-300">Asia/Karachi (PKT)</p>
          <p className="mt-1 font-mono-tabular">{nowPKTLabel}</p>
          <button
            type="button"
            onClick={toggleTheme}
            className="mt-3 flex w-full items-center justify-between rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap"
          >
            <span className="flex items-center gap-2">
              {theme === 'dark' ? (
                <Sun className="h-3.5 w-3.5 text-amber-400" />
              ) : (
                <Moon className="h-3.5 w-3.5 text-slate-600" />
              )}
              <span>{theme === 'dark' ? 'Light Mode' : 'Dark Mode'}</span>
            </span>
            <span className="text-[11px] text-slate-400 dark:text-slate-500">
              {theme === 'dark' ? 'On' : 'Off'}
            </span>
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-slate-900/40 dark:bg-slate-950/75"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative z-10 flex w-64 flex-col bg-white dark:bg-slate-900">
            <div className="flex h-16 items-center justify-between border-b border-slate-200 px-5 dark:border-slate-800">
              <span className="font-display text-lg font-bold text-slate-900 dark:text-slate-100">
                OutreachDesk
              </span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="rounded p-1 text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <nav className="flex-1 space-y-1 p-3">
              {navItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setActiveTab(item.id);
                    setMobileMenuOpen(false);
                  }}
                  className={`flex w-full items-center gap-2.5 rounded-md px-3 py-2.5 text-sm font-medium ${
                    activeTab === item.id
                      ? 'bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300'
                      : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800/70 dark:hover:text-slate-100'
                  }`}
                >
                  {item.icon}
                  <span>{item.label}</span>
                </button>
              ))}
            </nav>
            <div className="border-t border-slate-200 p-4 dark:border-slate-800">
              <button
                type="button"
                onClick={toggleTheme}
                className="flex w-full items-center justify-between rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <span className="flex items-center gap-2">
                  {theme === 'dark' ? (
                    <Sun className="h-3.5 w-3.5 text-amber-400" />
                  ) : (
                    <Moon className="h-3.5 w-3.5 text-slate-600" />
                  )}
                  <span>{theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}</span>
                </span>
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Workspace Top Bar */}
        <header className="flex h-16 items-center justify-between gap-4 border-b border-slate-200 bg-white px-4 dark:border-slate-800 dark:bg-slate-900 sm:px-6">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="rounded-md p-2 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800 lg:hidden"
              aria-label="Open navigation"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="flex items-center gap-2 text-sm truncate">
              <span className="text-slate-400 dark:text-slate-500">Workspace</span>
              <span className="text-slate-300 dark:text-slate-700">/</span>
              <h1 className="font-semibold text-slate-900 truncate dark:text-slate-100">
                {activeNavLabel}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              className="inline-flex items-center justify-center rounded-md border border-slate-200 bg-slate-50 p-2 text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700 dark:hover:text-slate-100"
            >
              {theme === 'dark' ? (
                <Sun className="h-4 w-4 text-amber-400" />
              ) : (
                <Moon className="h-4 w-4" />
              )}
            </button>

            {connectedGmail ? (
              <button
                type="button"
                onClick={() => setActiveTab('settings')}
                className="hidden sm:inline-flex items-center gap-2 rounded-md border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 whitespace-nowrap"
              >
                <span className="font-mono-tabular">{connectedGmail}</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={isLoggingIn}
                onClick={handleSignIn}
                className="gsi-material-button"
              >
                <div className="gsi-material-button-state" />
                <div className="gsi-material-button-content-wrapper">
                  <div className="gsi-material-button-icon">
                    <svg
                      version="1.1"
                      xmlns="http://www.w3.org/2000/svg"
                      viewBox="0 0 48 48"
                      style={{ display: 'block' }}
                    >
                      <path
                        fill="#EA4335"
                        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                      />
                      <path
                        fill="#4285F4"
                        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                      />
                      <path
                        fill="#FBBC05"
                        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                      />
                      <path
                        fill="#34A853"
                        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                      />
                    </svg>
                  </div>
                  <span>{isLoggingIn ? 'Connecting...' : 'Sign in with Google'}</span>
                </div>
              </button>
            )}

            <button
              type="button"
              onClick={() => setImportOpen(true)}
              className="rounded-md bg-blue-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap"
            >
              Import / Sheet
            </button>
          </div>
        </header>

        {/* Feedback Toast */}
        {toast && (
          <div
            className={`mx-4 mt-4 flex items-center justify-between rounded-md border px-4 py-2.5 text-xs font-medium sm:mx-6 ${
              toast.type === 'error'
                ? 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-800/80 dark:bg-rose-950/60 dark:text-rose-200'
                : 'border-blue-200 bg-blue-50 text-blue-900 dark:border-blue-800/80 dark:bg-blue-950/60 dark:text-blue-200'
            }`}
          >
            <span>{toast.text}</span>
            <button
              type="button"
              onClick={() => setToast(null)}
              className="ml-4 text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Viewport Content */}
        <main className="mx-auto w-full max-w-[1440px] flex-1 p-4 sm:p-6">
          {activeTab === 'dashboard' && (
            <DashboardView
              sites={sites}
              originalRows={originalRows}
              drafts={drafts}
              activityLog={activityLog}
              settings={settings}
              sheetConfig={sheetConfig}
              connectedEmail={connectedGmail}
              isResearching={isResearching}
              hasCompletedInitialResearch={hasCompletedInitialResearch}
              onNavigate={setActiveTab}
              onOpenImport={() => setImportOpen(true)}
              onRunResearchAll={handleRunResearchAll}
              onSignIn={handleSignIn}
            />
          )}

          {activeTab === 'websites' && (
            <WebsitesTableView
              sites={sites}
              originalRows={originalRows}
              activityLog={activityLog}
              settings={settings}
              sheetConfig={sheetConfig}
              syncingSheet={syncingSheet}
              savingFinalResults={savingFinalResults}
              isResearching={isResearching}
              onOpenImport={() => setImportOpen(true)}
              onSyncToSheet={handleManualSyncToSheet}
              onSaveFinalResults={handleSaveFinalResultsToSheet}
              onUpdateSite={handleUpdateSite}
              onDeleteSite={handleDeleteSite}
              onDetectAiOverviewCategoriesSingle={handleDetectAiOverviewCategoriesSingle}
              onClearAll={handleClearWorkspace}
            />
          )}

          {activeTab === 'research' && (
            <ResearchQueueView
              sites={sites}
              settings={settings}
              isResearching={isResearching}
              hasCompletedInitialResearch={hasCompletedInitialResearch}
              researchProgress={researchProgress}
              researchedToday={daily.researchedToday}
              onResearchAll={handleRunResearchAll}
              onAiOverviewCategoriesAll={handleRunAiOverviewCategoriesAll}
              onFindMissingEmailsAll={handleRunFindMissingEmailsAll}
              onStopBatch={() => {
                stopResearchRef.current = true;
              }}
              onResearchSingle={handleResearchSingle}
              onDetectAiOverviewCategoriesSingle={handleDetectAiOverviewCategoriesSingle}
              onUpdateSite={handleUpdateSite}
            />
          )}

          {activeTab === 'outreach' && (
            <EmailOutreachView
              sites={sites}
              drafts={drafts}
              settings={settings}
              templateRevision={templateRevision}
              connectedEmail={connectedGmail}
              hasGmailToken={Boolean(accessToken)}
              draftLoadStatus={draftLoadStatus}
              sentToday={daily.sentToday}
              sendingDraftId={sendingDraftId}
              autoQueuePaused={autoQueuePaused}
              queueNowMs={queueNowMs}
              generatingAiDraftId={generatingAiDraftId}
              isGeneratingAiBatch={isGeneratingAiBatch}
              onLoadGmailDraft={handleLoadGmailDraft}
              onUpdateSettings={handleUpdateSettings}
              onGenerateDrafts={handleGenerateDrafts}
              onRegenerateDrafts={handleRegenerateDrafts}
              onGenerateAiDrafts={handleGenerateAiDrafts}
              onGenerateAiDraftSingle={handleGenerateAiDraftSingle}
              onUpdateDraft={(draftId, patch) =>
                updateDraftsState((prev) =>
                  prev.map((d) =>
                    d.id === draftId ? { ...d, ...patch, isEdited: true } : d
                  )
                )
              }
              onApproveDraft={async (draftId) => {
                const target = draftsRef.current.find((d) => d.id === draftId);
                if (target) {
                  await queueDraftForAutoSend(target, 'Email Outreach');
                }
              }}
              onUnapproveDraft={handleUnapproveDraft}
              onToggleAutoQueuePaused={() =>
                setAutoQueuePaused((prev) => {
                  const next = !prev;
                  showToast(
                    next
                      ? 'Automatic sending queue paused.'
                      : 'Automatic sending queue resumed.'
                  );
                  return next;
                })
              }
              onSkipDraft={handleSkipDraft}
              onRetryDraft={handleRetryDraft}
              onSendApprovedSingle={handleSendApprovedSingle}
              onRequireSignIn={handleSignIn}
            />
          )}

          {activeTab === 'inbox' && (
            <InboxRepliesView
              sites={sites}
              replies={replies}
              drafts={drafts}
              settings={settings}
              templateRevision={templateRevision}
              isSyncingReplies={isSyncingReplies}
              connectedEmail={connectedGmail}
              hasGmailToken={Boolean(accessToken)}
              maxNegotiationBudgetPercent={settings.maxNegotiationBudgetPercent}
              sendingDraftId={sendingDraftId}
              generatingAiDraftId={generatingAiDraftId}
              onSyncReplies={handleSyncReplies}
              onQueueFollowUp={handleQueueFollowUp}
              onQueueStage1Negotiation={handleQueueStage1Negotiation}
              onSendStage1Negotiation={handleSendStage1Negotiation}
              onRunAutoStage1All={handleRunAutoStage1All}
              onQueueStage2Negotiation={handleQueueStage2Negotiation}
              onSendStage2Negotiation={handleSendStage2Negotiation}
              onRunAutoStage2All={handleRunAutoStage2All}
              onQueueStage3Negotiation={handleQueueStage3Negotiation}
              onSendStage3Negotiation={handleSendStage3Negotiation}
              onRunAutoStage3All={handleRunAutoStage3All}
              onQueueDealConfirmation={handleQueueDealConfirmation}
              onSendDealConfirmation={handleSendDealConfirmation}
              onRunAutoDealConfirmationAll={handleRunAutoDealConfirmationAll}
              onMarkNegotiationRejected={handleMarkNegotiationRejected}
              onArchiveVerifiedDeal={handleArchiveVerifiedDeal}
              onGenerateAiDraftSingle={handleGenerateAiDraftSingle}
              onUpdateInboxDraft={handleUpdateInboxDraft}
              onApproveInboxDraft={handleApproveInboxDraft}
              onSendInboxDraftNow={handleSendInboxDraftNow}
              onSkipInboxDraft={handleSkipInboxDraft}
              onRestoreInboxDraft={handleRestoreInboxDraft}
              onTranslateReplyToEnglish={handleTranslateReplyToEnglish}
              translatingReplyId={translatingReplyId}
              hasConnectedSheet={Boolean(sheetConfig.spreadsheetId)}
              onRequireSignIn={handleSignIn}
            />
          )}

          {activeTab === 'report' && (
            <FinalReportView
              sites={sites}
              originalRows={originalRows}
              activityLog={activityLog}
              sheetConfig={sheetConfig}
              writingReport={writingReport}
              onWriteReportToSheet={handleWriteReportToSheet}
            />
          )}

          {activeTab === 'settings' && (
            <SettingsView
              connectedEmail={connectedGmail}
              connectedName={authUser?.displayName || null}
              settings={settings}
              sheetConfig={sheetConfig}
              geminiStatus={geminiStatus}
              theme={theme}
              onChangeTheme={setTheme}
              onTestGeminiConnection={(modelOverride) =>
                handleTestGeminiConnection(modelOverride, false)
              }
              onUpdateSettings={handleUpdateSettings}
              onRefreshTemplates={handleRefreshTemplates}
              onUpdateSheetConfig={(patch) =>
                setSheetConfig((prev) => ({ ...prev, ...patch }))
              }
              onSignIn={handleSignIn}
              onSignOut={handleSignOut}
              onOpenImport={() => setImportOpen(true)}
            />
          )}
        </main>
      </div>

      {/* Modals */}
      <ImportSheetModal
        open={importOpen}
        accessToken={accessToken}
        sheetConfig={sheetConfig}
        onClose={() => setImportOpen(false)}
        onSheetConnected={handleSheetConnected}
        onImportUrls={handleImportUrls}
        onRequireSignIn={handleSignIn}
      />

      <ConfirmModal
        open={confirmState.open}
        title={confirmState.title}
        description={confirmState.description}
        details={confirmState.details}
        confirmLabel={confirmState.confirmLabel}
        tone={confirmState.tone}
        checkboxLabel={confirmState.checkboxLabel}
        checkboxDefaultChecked={confirmState.checkboxDefaultChecked}
        onConfirm={confirmState.onConfirm}
        onCancel={() => setConfirmState((s) => ({ ...s, open: false }))}
      />
    </div>
  );
}
