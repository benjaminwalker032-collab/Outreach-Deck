import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  FileSpreadsheet,
  Globe,
  Inbox,
  LayoutDashboard,
  Mail,
  Menu,
  Settings,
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
  computeDealStatus,
  computeFinalReport,
  DEFAULT_SETTINGS,
  deduplicateAndBuildRows,
  detectStageLabelFromEmail,
  extractTemplateSignatureSnippet,
  getDailyStatsPKT,
  mergeEmailHistory,
  personalizeTemplate,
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
  evaluateStage3Offer,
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
import {
  classifyEmailReplyDeterministically,
  evaluateCounterofferForAutoAccept,
  parseSimplePriceNumber,
} from './shared/replyClassifier.ts';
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

interface PendingSheetDeletion {
  domainName: string;
  websiteUrl: string;
}

interface PersistedWorkspace {
  sites: WebsiteRow[];
  originalRows: OriginalDataRow[];
  drafts: OutreachDraft[];
  replies: GmailReplyItem[];
  activityLog: ActivityLogEntry[];
  settings: OutreachSettings;
  sheetConfig: SheetConfig;
  pendingSheetDeletions?: PendingSheetDeletion[];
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
        pendingSheetDeletions: Array.isArray(parsed.pendingSheetDeletions)
          ? parsed.pendingSheetDeletions
          : [],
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
    pendingSheetDeletions: [],
    hasCompletedInitialResearch: false,
  };
}

export default function App() {
  const initial = useMemo(() => loadInitialWorkspace(), []);

  const [activeTab, setActiveTab] = useState<NavTab>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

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
  const [pendingSheetDeletions, setPendingSheetDeletions] = useState<
    PendingSheetDeletion[]
  >(initial.pendingSheetDeletions || []);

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
  const [isSendingQueue, setIsSendingQueue] = useState(false);
  const [queueCountdownSec, setQueueCountdownSec] = useState<number | null>(null);
  const stopQueueRef = useRef(false);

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
  const pendingSheetDeletionsRef = useRef(pendingSheetDeletions);
  pendingSheetDeletionsRef.current = pendingSheetDeletions;
  const flushingDeletionsRef = useRef(false);

  const [nowPKTLabel, setNowPKTLabel] = useState(() => formatPKTDateTime(new Date()));

  const [confirmState, setConfirmState] = useState<{
    open: boolean;
    title: string;
    description: string;
    details?: string[];
    confirmLabel?: string;
    tone?: 'primary' | 'warning' | 'danger';
    onConfirm: () => void;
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
        pendingSheetDeletions,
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
    pendingSheetDeletions,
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
    setSettings((prev) => ({ ...prev, ...patch }));
    if (patch.geminiModel && patch.geminiModel !== settingsRef.current.geminiModel) {
      setGeminiStatus({
        status: 'untested',
        model: patch.geminiModel,
        message: `Model changed to ${patch.geminiModel}. Click Test Gemini Connection to verify.`,
      });
    }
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
          await ensureFinalResultsTab(
            res.accessToken,
            sheetConfig.spreadsheetId,
            sheetConfig.finalResultsTabName || 'Final Results'
          );
        } catch {
          // Non-blocking tab check
        }
        await flushPendingSheetDeletions(res.accessToken, sheetConfig);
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
    const nextCfg: SheetConfig = {
      ...sheetConfigRef.current,
      spreadsheetId: meta.spreadsheetId,
      spreadsheetTitle: meta.title,
      workingTabName: workingTab,
      sourceTabName: sourceTab,
    };
    setSheetConfig(nextCfg);

    if (accessToken) {
      try {
        await ensureFinalResultsTab(
          accessToken,
          meta.spreadsheetId,
          nextCfg.finalResultsTabName || 'Final Results'
        );
      } catch {
        // Non-blocking tab check
      }
      await flushPendingSheetDeletions(accessToken, nextCfg);
      try {
        const existingMaster = await readMasterRows(
          accessToken,
          meta.spreadsheetId,
          workingTab
        );
        if (existingMaster.length > 0 && sites.length === 0) {
          setSites(existingMaster);
          showToast(
            `Connected "${meta.title}" and loaded ${existingMaster.length} row(s) from "${workingTab}".`
          );
          return;
        }
      } catch {
        // Sheet might be brand new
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
      try {
        await appendOriginalDataRows(
          accessToken,
          sheetConfig.spreadsheetId,
          sheetConfig.originalDataTabName,
          newOrig
        );
        const syncedAt = await syncMasterRowsToSheet(
          accessToken,
          sheetConfig.spreadsheetId,
          sheetConfig.workingTabName,
          updatedSites
        );
        setSheetConfig((prev) => ({ ...prev, lastSyncedPKT: syncedAt }));
      } catch (err) {
        showToast(
          `Imported locally, but Sheet sync failed: ${err instanceof Error ? err.message : 'error'}`,
          'error'
        );
      }
    }

    await addLog(
      'Import',
      '',
      `Imported ${newSites.length} unique domain(s) from ${sourceLabel} (${duplicatesCount} duplicates, ${invalidCount} invalid flagged in Original Data).`
    );
    showToast(
      `Added ${newSites.length} unique site(s). Flagged ${duplicatesCount} duplicate(s) and ${invalidCount} invalid URL(s).`
    );
  };

  const queuePendingSheetDeletion = (item: PendingSheetDeletion) => {
    const key = (item.domainName || item.websiteUrl).trim().toLowerCase();
    if (!key) return;
    setPendingSheetDeletions((prev) => {
      if (
        prev.some(
          (p) => (p.domainName || p.websiteUrl).trim().toLowerCase() === key
        )
      ) {
        return prev;
      }
      return [...prev, item];
    });
  };

  const flushPendingSheetDeletions = async (
    tokenOverride?: string | null,
    cfgOverride?: SheetConfig | null
  ): Promise<{ deletedCount: number; tabsUpdated: string[] } | null> => {
    if (flushingDeletionsRef.current) return null;
    const token = tokenOverride || accessTokenRef.current;
    const cfg = cfgOverride || sheetConfigRef.current;
    const pending = pendingSheetDeletionsRef.current;
    if (!token || !cfg.spreadsheetId || pending.length === 0) return null;
    flushingDeletionsRef.current = true;
    try {
      const res = await deleteSitesFromSpreadsheet(
        token,
        cfg.spreadsheetId,
        cfg,
        pending
      );
      pendingSheetDeletionsRef.current = [];
      setPendingSheetDeletions([]);
      setSheetConfig((prev) => ({
        ...prev,
        lastSyncedPKT: formatPKTDateTime(new Date()),
      }));
      return res;
    } catch {
      return null;
    } finally {
      flushingDeletionsRef.current = false;
    }
  };

  useEffect(() => {
    if (
      accessToken &&
      sheetConfig.spreadsheetId &&
      pendingSheetDeletions.length > 0
    ) {
      void flushPendingSheetDeletions(accessToken, sheetConfig).then((res) => {
        if (res && res.deletedCount > 0) {
          showToast(
            `Synced ${res.deletedCount} queued deletion(s) with Google Sheet.`
          );
        }
      });
    }
  }, [accessToken, sheetConfig.spreadsheetId, pendingSheetDeletions.length]);

  const syncSitesIfConnected = async (updatedSites: WebsiteRow[]) => {
    const token = accessTokenRef.current;
    const cfg = sheetConfigRef.current;
    if (!token || !cfg.spreadsheetId) return;
    try {
      await flushPendingSheetDeletions(token, cfg);
      const syncedAt = await syncMasterRowsToSheet(
        token,
        cfg.spreadsheetId,
        cfg.workingTabName,
        updatedSites
      );
      setSheetConfig((prev) => ({ ...prev, lastSyncedPKT: syncedAt }));
    } catch (err) {
      showToast(
        `Google Sheet sync warning: ${err instanceof Error ? err.message : 'error'}`,
        'error'
      );
    }
  };

  const handleManualSyncToSheet = () => {
    if (!accessToken || !sheetConfig.spreadsheetId) {
      setImportOpen(true);
      return;
    }
    const finalResultsTab = sheetConfig.finalResultsTabName || 'Final Results';
    setConfirmState({
      open: true,
      title: 'Sync Master Rows to Google Sheet?',
      description: `This will non-destructively update ${sites.length} row(s) in "${sheetConfig.workingTabName}" and save outcomes in "${finalResultsTab}" inside "${sheetConfig.spreadsheetTitle}". Existing historical records are NEVER deleted or cleared.`,
      confirmLabel: 'Sync to Sheet',
      tone: 'primary',
      onConfirm: async () => {
        setConfirmState((s) => ({ ...s, open: false }));
        setSyncingSheet(true);
        try {
          await flushPendingSheetDeletions(accessToken, sheetConfig);
          const syncedAt = await syncMasterRowsToSheet(
            accessToken,
            sheetConfig.spreadsheetId,
            sheetConfig.workingTabName,
            sites
          );
          const finalRes = await upsertFinalResultsToSheet(
            accessToken,
            sheetConfig.spreadsheetId,
            finalResultsTab,
            sites
          );
          setSheetConfig((prev) => ({ ...prev, lastSyncedPKT: syncedAt }));
          await addLog(
            'Sheet Sync',
            '',
            `Synced ${sites.length} rows to "${sheetConfig.workingTabName}" and saved to "${finalResultsTab}" (${finalRes.appendedCount} appended, ${finalRes.updatedCount} updated).`
          );
          showToast(
            `Synced to Google Sheets (${finalRes.appendedCount + finalRes.updatedCount} Final Results updated).`
          );
        } catch (err) {
          showToast(
            err instanceof Error ? err.message : 'Sheet sync failed.',
            'error'
          );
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
    setConfirmState({
      open: true,
      title: `Save Outcomes to "${finalResultsTab}"?`,
      description: `This will append new websites and update matching domains in "${finalResultsTab}" inside "${sheetConfig.spreadsheetTitle}" (Website URL, Domain Name, Country, Quoted Price, Final Price, Category). Existing rows from previous tasks are preserved and never cleared.`,
      confirmLabel: 'Save to Final Results',
      tone: 'primary',
      onConfirm: async () => {
        setConfirmState((s) => ({ ...s, open: false }));
        setSavingFinalResults(true);
        try {
          await flushPendingSheetDeletions(accessToken, sheetConfig);
          const res = await upsertFinalResultsToSheet(
            accessToken,
            sheetConfig.spreadsheetId,
            finalResultsTab,
            sites
          );
          await addLog(
            'Final Results Saved',
            '',
            `Saved to "${finalResultsTab}": ${res.appendedCount} appended, ${res.updatedCount} updated (previous rows preserved).`
          );
          showToast(
            `Saved to "${finalResultsTab}" (${res.appendedCount} appended, ${res.updatedCount} updated). Previous records remain preserved.`
          );
        } catch (err) {
          showToast(
            err instanceof Error ? err.message : 'Failed to save Final Results.',
            'error'
          );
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
        stopQueueRef.current = true;
        setIsResearching(false);
        setHasCompletedInitialResearch(false);
        setIsSendingQueue(false);
        setQueueCountdownSec(null);
        setResearchProgress({ current: 0, total: 0, currentDomain: '' });
        setSites([]);
        setOriginalRows([]);
        setDrafts([]);
        setReplies([]);
        setActivityLog([]);
        setPendingSheetDeletions([]);
        setSheetConfig((prev) => ({ ...prev, lastSyncedPKT: '' }));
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
    const hasActiveToken = Boolean(accessTokenRef.current);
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
    if (hasSheetConfigured && hasActiveToken) {
      details.push(
        `Corresponding row(s) for ${site.domainName} in "${sheetTitle}" will also be deleted automatically`
      );
    } else if (hasSheetConfigured && !hasActiveToken) {
      details.push(
        `Connected sheet "${sheetTitle}" will sync deletion automatically once you sign in with Google`
      );
    }
    details.push(
      'All other website records and unrelated spreadsheet data remain untouched'
    );

    setConfirmState({
      open: true,
      title: `Delete ${site.domainName}?`,
      description: hasSheetConfigured
        ? `Are you sure you want to remove "${site.domainName}" from the Websites Table and the connected spreadsheet ("${sheetTitle}")? Unrelated website records and other spreadsheet data will not be affected.`
        : `Are you sure you want to remove "${site.domainName}" from the Websites Table? Other website records will not be affected.`,
      details,
      confirmLabel: 'Delete Website',
      tone: 'danger',
      onConfirm: async () => {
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
        const deletionTarget: PendingSheetDeletion = {
          domainName: site.domainName,
          websiteUrl: site.websiteUrl,
        };

        if (latestCfg.spreadsheetId) {
          if (token) {
            const batch = [...pendingSheetDeletionsRef.current, deletionTarget];
            try {
              const sheetRes = await deleteSitesFromSpreadsheet(
                token,
                latestCfg.spreadsheetId,
                latestCfg,
                batch
              );
              setPendingSheetDeletions([]);
              setSheetConfig((prev) => ({
                ...prev,
                lastSyncedPKT: formatPKTDateTime(new Date()),
              }));
              const sheetSummary =
                sheetRes.deletedCount > 0
                  ? `Removed ${site.domainName} from Websites Table and deleted ${sheetRes.deletedCount} matching row(s) from ${sheetRes.tabsUpdated.join(', ')}.`
                  : `Removed ${site.domainName} from Websites Table (no matching row found in spreadsheet).`;
              void addLog('Site Deleted', site.domainName, sheetSummary);
              showToast(
                sheetRes.deletedCount > 0
                  ? `Deleted ${site.domainName} from Websites Table and Google Sheet.`
                  : `Deleted ${site.domainName} from Websites Table.`
              );
            } catch (err) {
              queuePendingSheetDeletion(deletionTarget);
              const errMsg =
                err instanceof Error ? err.message : 'Google Sheet sync error';
              void addLog(
                'Site Deleted',
                site.domainName,
                `Removed ${site.domainName} from Websites Table; spreadsheet sync queued (${errMsg}).`
              );
              showToast(
                `Deleted ${site.domainName} from Websites Table. Spreadsheet removal queued — ${errMsg}`,
                'error'
              );
            }
          } else {
            queuePendingSheetDeletion(deletionTarget);
            void addLog(
              'Site Deleted',
              site.domainName,
              `Removed ${site.domainName} from Websites Table; spreadsheet deletion queued until Google Workspace reconnects.`
            );
            showToast(
              `Deleted ${site.domainName} from Websites Table. Click "Sign in with Google" to sync deletion to your connected spreadsheet.`,
              'error'
            );
          }
          return;
        }

        void addLog(
          'Site Deleted',
          site.domainName,
          `Removed ${site.domainName} individually from Websites Table.`
        );
        showToast(`Deleted ${site.domainName} from Websites Table.`);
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

  const requestGeminiOutreachDraft = async (params: {
    domainName: string;
    siteName?: string;
    websiteUrl: string;
    country?: string;
    categories: string[];
    aiOverview?: string;
    qualityAnalysis?: string;
    language: 'en' | 'es';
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
      });
      setDrafts((prev) =>
        prev.map((d) =>
          d.id === draft.id
            ? { ...d, subject: generated.subject, body: generated.body }
            : d
        )
      );
      showToast(
        `Generated personalized Gemini draft for ${draft.domainName} (${generated.model}).`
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

    const emailCheck = isValidOutreachEmail(draft.toEmail);
    if (!emailCheck.valid) {
      const reason = emailCheck.reason || 'Invalid recipient email address.';
      setDrafts((prev) =>
        prev.map((d) =>
          d.id === draft.id
            ? { ...d, approvalStatus: 'Failed', errorReason: reason }
            : d
        )
      );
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
        setDrafts((prev) =>
          prev.map((d) =>
            d.id === draft.id
              ? {
                  ...d,
                  approvalStatus: 'Skipped',
                  errorReason: `Duplicate ${label} prevented.`,
                }
              : d
          )
        );
        showToast(
          `Duplicate prevented: ${label} already sent for ${draft.domainName}.`,
          'error'
        );
        return 'failed';
      }
    }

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
          setDrafts((prev) =>
            prev.map((d) =>
              d.id === draft.id
                ? { ...d, approvalStatus: 'Failed', errorReason: manualReason }
                : d
            )
          );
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
          setDrafts((prev) =>
            prev.map((d) =>
              d.id === draft.id
                ? { ...d, approvalStatus: 'Skipped', errorReason: dupMsg }
                : d
            )
          );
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
        setDrafts((prev) =>
          prev.map((d) =>
            d.id === draft.id
              ? {
                  ...d,
                  subject: outgoingSubject,
                  toEmail: outgoingToEmail,
                  threadId: res.threadId || outgoingThreadId,
                  approvalStatus: 'Sent',
                  errorReason: undefined,
                }
              : d
          )
        );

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

      setDrafts((prev) =>
        prev.map((d) =>
          d.id === draft.id
            ? { ...d, approvalStatus: 'Failed', errorReason: reason }
            : d
        )
      );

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
      setDrafts((prev) =>
        prev.map((d) =>
          d.id === draft.id
            ? { ...d, approvalStatus: 'Failed', errorReason: reason }
            : d
        )
      );
      showToast(`Send error for ${draft.toEmail}: ${reason}`, 'error');
      return 'failed';
    } finally {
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

  const handleStartPacedQueue = async () => {
    if (!accessTokenRef.current || !connectedGmailRef.current) {
      await handleSignIn();
      return;
    }

    const approved = draftsRef.current.filter(
      (d) => d.approvalStatus === 'Approved'
    );
    if (approved.length === 0) return;

    setConfirmState({
      open: true,
      title: `Start paced Gmail queue for ${approved.length} approved email(s)?`,
      description: `Emails will be sent from ${connectedGmailRef.current} with random ${settingsRef.current.minDelayMinutes}–${settingsRef.current.maxDelayMinutes} minute gaps, respecting daily limits (${settingsRef.current.dailyEmailLimit}/day PKT).`,
      details: approved.map((d) => `${d.domainName} -> ${d.toEmail}`),
      confirmLabel: 'Start Paced Sending',
      tone: 'primary',
      onConfirm: async () => {
        setConfirmState((s) => ({ ...s, open: false }));
        setIsSendingQueue(true);
        stopQueueRef.current = false;

        try {
          for (let i = 0; i < approved.length; i++) {
            if (stopQueueRef.current) break;
            const latestDraft =
              draftsRef.current.find((d) => d.id === approved[i].id) || approved[i];
            if (latestDraft.approvalStatus !== 'Approved') continue;

            const outcome = await executeSingleDraftSend(latestDraft);
            if (outcome === 'stop') break;

            if (i < approved.length - 1 && !stopQueueRef.current) {
              const curSettings = settingsRef.current;
              const minSec = Math.max(1, curSettings.minDelayMinutes) * 60;
              const maxSec = Math.max(minSec, curSettings.maxDelayMinutes * 60);
              const waitSec =
                Math.floor(Math.random() * (maxSec - minSec + 1)) + minSec;
              for (let rem = waitSec; rem > 0; rem--) {
                if (stopQueueRef.current) break;
                setQueueCountdownSec(rem);
                await new Promise((r) => setTimeout(r, 1000));
              }
              setQueueCountdownSec(null);
            }
          }
        } finally {
          setIsSendingQueue(false);
          setQueueCountdownSec(null);
        }
      },
    });
  };

  const handleRetryDraft = (draftId: string) => {
    const target = drafts.find((d) => d.id === draftId);
    setDrafts((prev) =>
      prev.map((d) =>
        d.id === draftId
          ? { ...d, approvalStatus: 'Pending Approval', errorReason: undefined }
          : d
      )
    );
    if (target) {
      setSites((prev) =>
        prev.map((s) =>
          s.id === target.siteId && s.emailStatus === 'Failed'
            ? { ...s, emailStatus: 'Not Started' as const }
            : s
        )
      );
      showToast(`Moved ${target.domainName} back to the approval queue for retry.`);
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
      d.id === draftId ? { ...d, approvalStatus: 'Skipped' as const } : d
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

  const handleApproveInboxDraft = async (draft: OutreachDraft) => {
    const existing = draftsRef.current.find((d) => d.id === draft.id) || draft;
    const approvedDraft: OutreachDraft = {
      ...existing,
      approvalStatus: 'Approved',
      errorReason: undefined,
    };
    upsertInboxDraftState(approvedDraft);
    await addLog(
      'Email Approved',
      approvedDraft.domainName,
      `Approved suggested response (${approvedDraft.subject}) in Inbox & Replies.`
    );
    showToast(`Approved response for ${approvedDraft.domainName}. Ready to Send Now.`);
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
        ? { ...d, approvalStatus: 'Pending Approval' as const, errorReason: undefined }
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
    if (!accessTokenRef.current || !connectedGmailRef.current) {
      await handleSignIn();
      return;
    }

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
        'No eligible quoted sites pending Stage 1 negotiation (already sent, missing thread, or missing quote/email).'
      );
      return;
    }

    const prepared = candidates
      .map((s) => ({ site: s, draft: createStage1NegotiationDraft(s) }))
      .filter((item): item is { site: WebsiteRow; draft: OutreachDraft } =>
        Boolean(item.draft)
      );

    setConfirmState({
      open: true,
      title: `Send Stage 1 Negotiation (${curPricing.stage1Percent}% / $${curPricing.stage1MinPrice} min) to ${prepared.length} publisher(s)?`,
      description: `Each email replies within the original Gmail thread using ${curPricing.stage1Percent}% of the publisher's quoted price (minimum $${curPricing.stage1MinPrice}).`,
      details: prepared.map(
        ({ site, draft }) =>
          `${site.domainName}: Quoted ${site.quotedPrice} → Stage 1 Offer ${draft.negotiationOffer} (${draft.toEmail})`
      ),
      confirmLabel: `Send ${prepared.length} Stage 1 Offer(s)`,
      tone: 'primary',
      onConfirm: async () => {
        setConfirmState((s) => ({ ...s, open: false }));
        let sentCount = 0;
        for (const { draft } of prepared) {
          setDrafts((prev) => [draft, ...prev]);
          draftsRef.current = [draft, ...draftsRef.current];
          const outcome = await executeSingleDraftSend(draft);
          if (outcome === 'sent') sentCount++;
          if (outcome === 'stop') break;
        }
        showToast(`Stage 1 negotiation completed: ${sentCount} offer(s) sent.`);
      },
    });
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
    if (!accessTokenRef.current || !connectedGmailRef.current) {
      await handleSignIn();
      return;
    }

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
        `No eligible sites awaiting Stage 2 (${curPricing.stage2Percent}%) negotiation.`
      );
      return;
    }

    const prepared = candidates
      .map((s) => ({ site: s, draft: createStage2NegotiationDraft(s) }))
      .filter((item): item is { site: WebsiteRow; draft: OutreachDraft } =>
        Boolean(item.draft)
      );

    setConfirmState({
      open: true,
      title: `Send Stage 2 Negotiation to ${prepared.length} publisher(s)?`,
      description: `Each reply is sent inside the original Gmail thread using ${curPricing.stage2Percent}% of the publisher's original quote (or Stage 1 min + $${curPricing.stage2Increment} when below minimum).`,
      details: prepared.map(
        ({ site, draft }) =>
          `${site.domainName}: Original Quote ${site.quotedPrice} → Stage 2 Offer ${draft.negotiationOffer} (${draft.toEmail})`
      ),
      confirmLabel: `Send ${prepared.length} Stage 2 Offer(s)`,
      tone: 'primary',
      onConfirm: async () => {
        setConfirmState((s) => ({ ...s, open: false }));
        let sentCount = 0;
        for (const { draft } of prepared) {
          setDrafts((prev) => [draft, ...prev]);
          draftsRef.current = [draft, ...draftsRef.current];
          const outcome = await executeSingleDraftSend(draft);
          if (outcome === 'sent') sentCount++;
          if (outcome === 'stop') break;
        }
        showToast(`Stage 2 negotiation completed: ${sentCount} offer(s) sent.`);
      },
    });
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
    if (!accessTokenRef.current || !connectedGmailRef.current) {
      await handleSignIn();
      return;
    }

    const candidates = sitesRef.current.filter((s) => {
      if (s.optedOut) return false;
      if (!isStage3EligibleStage(s)) return false;
      if (!s.gmailThreadId && !s.replyThreadId) return false;
      if (!isValidOutreachEmail(s.contactEmail).valid) return false;
      if (hasExistingStage3Negotiation(s, draftsRef.current)) return false;
      return true;
    });

    if (candidates.length === 0) {
      showToast('No eligible sites awaiting Stage 3 best-rate request.');
      return;
    }

    const prepared = candidates
      .map((s) => ({ site: s, draft: createStage3NegotiationDraft(s) }))
      .filter((item): item is { site: WebsiteRow; draft: OutreachDraft } =>
        Boolean(item.draft)
      );

    setConfirmState({
      open: true,
      title: `Send Stage 3 Best Rate Request to ${prepared.length} publisher(s)?`,
      description: `Replies inside each original Gmail thread asking for their best discounted rate for long-term cooperation.`,
      details: prepared.map(
        ({ site, draft }) =>
          `${site.domainName}: Original Quote ${site.quotedPrice || 'N/A'} (${draft.toEmail})`
      ),
      confirmLabel: `Send ${prepared.length} Stage 3 Request(s)`,
      tone: 'primary',
      onConfirm: async () => {
        setConfirmState((s) => ({ ...s, open: false }));
        let sentCount = 0;
        for (const { draft } of prepared) {
          setDrafts((prev) => [draft, ...prev]);
          draftsRef.current = [draft, ...draftsRef.current];
          const outcome = await executeSingleDraftSend(draft);
          if (outcome === 'sent') sentCount++;
          if (outcome === 'stop') break;
        }
        showToast(`Stage 3 requests completed: ${sentCount} sent.`);
      },
    });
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
    if (!accessTokenRef.current || !connectedGmailRef.current) {
      await handleSignIn();
      return;
    }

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
      const alreadySent = draftsRef.current.some(
        (d) =>
          d.isNegotiation &&
          d.negotiationStage === 4 &&
          (d.siteId === s.id || d.domainName.toLowerCase() === s.domainName.toLowerCase()) &&
          d.approvalStatus === 'Sent'
      );
      return !alreadySent;
    });

    if (candidates.length === 0) {
      showToast('No accepted deals awaiting Deal Confirmation Email.');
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
        const existingPending = draftsRef.current.find(
          (d) =>
            d.isNegotiation &&
            d.negotiationStage === 4 &&
            (d.siteId === s.id || d.domainName.toLowerCase() === s.domainName.toLowerCase()) &&
            d.approvalStatus !== 'Sent' &&
            d.approvalStatus !== 'Skipped'
        );
        const draft = existingPending || createDealConfirmationDraft(s, agreedPrice);
        return draft ? { site: s, draft, isNew: !existingPending } : null;
      })
      .filter(
        (item): item is { site: WebsiteRow; draft: OutreachDraft; isNew: boolean } =>
          Boolean(item)
      );

    setConfirmState({
      open: true,
      title: `Send Deal Confirmation Email to ${prepared.length} accepted publisher(s)?`,
      description: `Sends the Deal Confirmation Email inside each existing Gmail thread confirming the agreed price, do-follow backlink, and PayPal/Payoneer payment terms.`,
      details: prepared.map(
        ({ site, draft }) =>
          `${site.domainName}: Agreed Price ${draft.dealPrice || draft.negotiationOffer} (${draft.toEmail})`
      ),
      confirmLabel: `Send ${prepared.length} Deal Confirmation(s)`,
      tone: 'primary',
      onConfirm: async () => {
        setConfirmState((s) => ({ ...s, open: false }));
        let sentCount = 0;
        for (const { draft, isNew } of prepared) {
          if (isNew) {
            setDrafts((prev) => [draft, ...prev]);
            draftsRef.current = [draft, ...draftsRef.current];
          }
          const outcome = await executeSingleDraftSend(draft);
          if (outcome === 'sent') sentCount++;
          if (outcome === 'stop') break;
        }
        showToast(`Deal Confirmation completed: ${sentCount} email(s) sent.`);
      },
    });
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
      const stage2EligibleFromSync = new Set<string>();
      const stage3EligibleFromSync = new Set<string>();
      const dealConfirmEligibleFromSync = new Set<string>();
      const dealConfirmReplyMsgIds = new Map<string, string>();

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

        const parsedOffer = calculateStage1Offer(extractedPrice, curPricing);
        classifiedItems.push({
          ...raw,
          classification,
          extractedPrice,
          extractedTerms,
          detectedLanguage,
          translatedSubjectEn: cleanTranslatedSubject || undefined,
          translatedBodyEn: cleanTranslatedBody || undefined,
          replyAnalysisSummary,
          numericPrice: parsedOffer.numericQuote,
        });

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

        const counterEval = evaluateCounterofferForAutoAccept({
          subject: englishSubject,
          bodyText: englishBody,
          extractedPrice,
          extractedTerms,
          classification,
          negotiationDecision,
          knownOfferPrices: targetSite
            ? [
                targetSite.quotedPrice,
                targetSite.negotiationOffer || '',
                targetSite.negotiationStage2Offer || '',
              ]
            : [],
        });
        const canAutoAcceptCounteroffer =
          Boolean(extractedPrice) &&
          counterEval.isClearGuestPostCounteroffer &&
          (modelCounterEligible ?? true);
        const counterHoldReason = !canAutoAcceptCounteroffer
          ? counterEval.holdReason ||
            (modelCounterHoldReason || '').trim() ||
            'Manual review required before accepting counteroffer.'
          : '';

        if (
          isResponseToStage1 &&
          classification !== 'Out-of-Office' &&
          classification !== 'Bounced'
        ) {
          const stage1OfferStr =
            targetSite?.negotiationOffer ||
            calculateStage1Offer(targetSite?.quotedPrice || '', curPricing).formattedOffer ||
            extractedPrice;
          const stage2Calc = calculateStage2Offer(targetSite?.quotedPrice || '', curPricing);

          if (negotiationDecision === 'Accepted') {
            const extractedNum = parseSimplePriceNumber(extractedPrice);
            const stage1Num = parseSimplePriceNumber(stage1OfferStr);
            const agreedStage1Price =
              extractedPrice &&
              extractedNum !== null &&
              stage1Num !== null &&
              extractedNum < stage1Num
                ? extractedPrice
                : stage1OfferStr || extractedPrice;
            dealConfirmEligibleFromSync.add(raw.siteId);
            dealConfirmReplyMsgIds.set(raw.siteId, raw.messageId);
            stage2EligibleFromSync.delete(raw.siteId);

            // Skip any obsolete unsent Stage 1/2/3 drafts so Deal Confirmation takes over cleanly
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

            nextSites = nextSites.map((s) =>
              s.id === raw.siteId
                ? {
                    ...s,
                    negotiationOffer: stage1OfferStr || s.negotiationOffer,
                    negotiationStage: 'Awaiting Final Approval' as const,
                    negotiationOutcome: 'Accepted' as const,
                    finalPrice: agreedStage1Price,
                    negotiationResponse: responseSummary,
                    termsOffered: extractedTerms || s.termsOffered,
                    lastIncomingMessageId: raw.messageId,
                    lastReplyDate: raw.receivedAtPKT,
                    remarks: `${s.remarks ? `${s.remarks} · ` : ''}Stage 1 accepted (${agreedStage1Price}) on ${raw.receivedAtPKT} — moving to Deal Confirmation`,
                  }
                : s
            );
            await addLog(
              'Negotiation Reply',
              raw.domainName,
              `Publisher accepted Stage 1 offer (${agreedStage1Price}). Proceeding to Deal Confirmation Email.`
            );
          } else if (negotiationDecision === 'Hard Declined') {
            nextSites = nextSites.map((s) =>
              s.id === raw.siteId
                ? {
                    ...s,
                    replyStatus: 'Replied — Declined' as const,
                    negotiationStage: 'Negotiation Rejected' as const,
                    negotiationOutcome: 'Negotiation Rejected' as const,
                    negotiationResponse: responseSummary,
                    optedOut: true,
                    lastIncomingMessageId: raw.messageId,
                    lastReplyDate: raw.receivedAtPKT,
                    remarks: `${s.remarks ? `${s.remarks} · ` : ''}Publisher declined guest posts (${raw.receivedAtPKT})`,
                  }
                : s
            );
            await addLog(
              'Negotiation Reply',
              raw.domainName,
              `Publisher declined participation after Stage 1.`
            );
          } else if (
            extractedPrice &&
            (negotiationDecision === 'Counteroffer' || classification === 'Price Quoted')
          ) {
            const preservedStage2 =
              targetSite?.negotiationStage2Offer ||
              (stage2Calc.valid ? stage2Calc.formattedOffer : '');
            if (canAutoAcceptCounteroffer) {
              dealConfirmEligibleFromSync.add(raw.siteId);
              dealConfirmReplyMsgIds.set(raw.siteId, raw.messageId);
              stage2EligibleFromSync.delete(raw.siteId);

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

              nextSites = nextSites.map((s) =>
                s.id === raw.siteId
                  ? {
                      ...s,
                      negotiationOffer: stage1OfferStr || s.negotiationOffer,
                      negotiationStage2Offer: preservedStage2 || s.negotiationStage2Offer,
                      publisherCounteroffer: extractedPrice,
                      finalPrice: extractedPrice,
                      negotiationStage: 'Awaiting Final Approval' as const,
                      negotiationOutcome: 'Accepted' as const,
                      negotiationResponse: responseSummary,
                      termsOffered: extractedTerms || s.termsOffered,
                      lastIncomingMessageId: raw.messageId,
                      lastReplyDate: raw.receivedAtPKT,
                      remarks: `${s.remarks ? `${s.remarks} · ` : ''}Clear counteroffer auto-accepted (${extractedPrice}); Stage 1 (${stage1OfferStr || 'N/A'}) & Stage 2 (${preservedStage2 || 'N/A'}) preserved — moving to Deal Confirmation`,
                    }
                  : s
              );
              await addLog(
                'Negotiation Reply',
                raw.domainName,
                `Auto-accepted clear webmaster counteroffer (${extractedPrice}) after Stage 1. Preserved Stage 1 (${stage1OfferStr || 'N/A'}) & Stage 2 (${preservedStage2 || 'N/A'}).`
              );
            } else {
              nextSites = nextSites.map((s) =>
                s.id === raw.siteId
                  ? {
                      ...s,
                      negotiationOffer: stage1OfferStr || s.negotiationOffer,
                      negotiationStage2Offer: preservedStage2 || s.negotiationStage2Offer,
                      negotiationStage: 'Manual Review Required' as const,
                      negotiationOutcome: 'Manual Review Required' as const,
                      publisherCounteroffer: extractedPrice,
                      finalPrice: '',
                      negotiationResponse: responseSummary,
                      termsOffered: extractedTerms || s.termsOffered,
                      lastIncomingMessageId: raw.messageId,
                      lastReplyDate: raw.receivedAtPKT,
                      remarks: `${s.remarks ? `${s.remarks} · ` : ''}Counteroffer (${extractedPrice}) held: ${counterHoldReason}`,
                    }
                  : s
              );
              await addLog(
                'Negotiation Reply',
                raw.domainName,
                `Held Stage 1 counteroffer (${extractedPrice}) for manual review: ${counterHoldReason}`
              );
            }
          } else {
            stage2EligibleFromSync.add(raw.siteId);
            nextSites = nextSites.map((s) =>
              s.id === raw.siteId
                ? {
                    ...s,
                    negotiationStage: 'Awaiting Publisher Response' as const,
                    negotiationOutcome: 'In Progress' as const,
                    negotiationStage2Offer: stage2Calc.valid
                      ? stage2Calc.formattedOffer
                      : s.negotiationStage2Offer || '',
                    negotiationResponse: responseSummary,
                    finalPrice: '',
                    termsOffered: extractedTerms || s.termsOffered,
                    lastIncomingMessageId: raw.messageId,
                    lastReplyDate: raw.receivedAtPKT,
                    remarks: `${s.remarks ? `${s.remarks} · ` : ''}Stage 1 response (${negotiationDecision}) on ${raw.receivedAtPKT} — ready for Stage 2 (${stage2Calc.formattedOffer || `${curPricing.stage2Percent}%`})`,
                  }
                : s
            );
            await addLog(
              'Negotiation Reply',
              raw.domainName,
              `Stage 1 ${negotiationDecision}: ${responseSummary.slice(0, 120)}`
            );
          }
        } else if (
          isResponseToStage2 &&
          classification !== 'Out-of-Office' &&
          classification !== 'Bounced'
        ) {
          const stage1OfferPreserved =
            targetSite?.negotiationOffer ||
            calculateStage1Offer(targetSite?.quotedPrice || '', curPricing).formattedOffer ||
            '';
          const stage2OfferStr =
            targetSite?.negotiationStage2Offer ||
            calculateStage2Offer(targetSite?.quotedPrice || '', curPricing).formattedOffer ||
            extractedPrice;

          if (negotiationDecision === 'Accepted') {
            const extractedNum = parseSimplePriceNumber(extractedPrice);
            const stage2Num = parseSimplePriceNumber(stage2OfferStr);
            const agreedStage2Price =
              extractedPrice &&
              extractedNum !== null &&
              stage2Num !== null &&
              extractedNum < stage2Num
                ? extractedPrice
                : stage2OfferStr || extractedPrice;
            dealConfirmEligibleFromSync.add(raw.siteId);
            dealConfirmReplyMsgIds.set(raw.siteId, raw.messageId);
            stage3EligibleFromSync.delete(raw.siteId);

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

            nextSites = nextSites.map((s) =>
              s.id === raw.siteId
                ? {
                    ...s,
                    negotiationOffer: stage1OfferPreserved || s.negotiationOffer,
                    negotiationStage2Offer: stage2OfferStr || s.negotiationStage2Offer,
                    negotiationStage: 'Awaiting Final Approval' as const,
                    negotiationOutcome: 'Accepted' as const,
                    finalPrice: agreedStage2Price,
                    negotiationResponse: responseSummary,
                    termsOffered: extractedTerms || s.termsOffered,
                    lastIncomingMessageId: raw.messageId,
                    lastReplyDate: raw.receivedAtPKT,
                    remarks: `${s.remarks ? `${s.remarks} · ` : ''}Stage 2 accepted (${agreedStage2Price}) on ${raw.receivedAtPKT} — moving to Deal Confirmation`,
                  }
                : s
            );
            await addLog(
              'Negotiation Reply',
              raw.domainName,
              `Publisher accepted Stage 2 offer (${agreedStage2Price}). Proceeding to Deal Confirmation Email.`
            );
          } else if (negotiationDecision === 'Hard Declined') {
            nextSites = nextSites.map((s) =>
              s.id === raw.siteId
                ? {
                    ...s,
                    replyStatus: 'Replied — Declined' as const,
                    negotiationStage: 'Negotiation Rejected' as const,
                    negotiationOutcome: 'Negotiation Rejected' as const,
                    negotiationResponse: responseSummary,
                    optedOut: true,
                    lastIncomingMessageId: raw.messageId,
                    lastReplyDate: raw.receivedAtPKT,
                    remarks: `${s.remarks ? `${s.remarks} · ` : ''}Publisher declined guest posts after Stage 2 (${raw.receivedAtPKT})`,
                  }
                : s
            );
            await addLog(
              'Negotiation Reply',
              raw.domainName,
              `Publisher opted out after Stage 2.`
            );
          } else if (
            extractedPrice &&
            (negotiationDecision === 'Counteroffer' || classification === 'Price Quoted')
          ) {
            if (canAutoAcceptCounteroffer) {
              dealConfirmEligibleFromSync.add(raw.siteId);
              dealConfirmReplyMsgIds.set(raw.siteId, raw.messageId);
              stage3EligibleFromSync.delete(raw.siteId);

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

              nextSites = nextSites.map((s) =>
                s.id === raw.siteId
                  ? {
                      ...s,
                      negotiationOffer: stage1OfferPreserved || s.negotiationOffer,
                      negotiationStage2Offer: stage2OfferStr || s.negotiationStage2Offer,
                      publisherCounteroffer: extractedPrice,
                      finalPrice: extractedPrice,
                      negotiationStage: 'Awaiting Final Approval' as const,
                      negotiationOutcome: 'Accepted' as const,
                      negotiationResponse: responseSummary,
                      termsOffered: extractedTerms || s.termsOffered,
                      lastIncomingMessageId: raw.messageId,
                      lastReplyDate: raw.receivedAtPKT,
                      remarks: `${s.remarks ? `${s.remarks} · ` : ''}Clear counteroffer auto-accepted (${extractedPrice}); Stage 1 (${stage1OfferPreserved || 'N/A'}) & Stage 2 (${stage2OfferStr || 'N/A'}) preserved — moving to Deal Confirmation`,
                    }
                  : s
              );
              await addLog(
                'Negotiation Reply',
                raw.domainName,
                `Auto-accepted clear webmaster counteroffer (${extractedPrice}) after Stage 2. Preserved Stage 1 (${stage1OfferPreserved || 'N/A'}) & Stage 2 (${stage2OfferStr || 'N/A'}).`
              );
            } else {
              nextSites = nextSites.map((s) =>
                s.id === raw.siteId
                  ? {
                      ...s,
                      negotiationOffer: stage1OfferPreserved || s.negotiationOffer,
                      negotiationStage2Offer: stage2OfferStr || s.negotiationStage2Offer,
                      negotiationStage: 'Manual Review Required' as const,
                      negotiationOutcome: 'Manual Review Required' as const,
                      publisherCounteroffer: extractedPrice,
                      finalPrice: '',
                      negotiationResponse: responseSummary,
                      termsOffered: extractedTerms || s.termsOffered,
                      lastIncomingMessageId: raw.messageId,
                      lastReplyDate: raw.receivedAtPKT,
                      remarks: `${s.remarks ? `${s.remarks} · ` : ''}Counteroffer (${extractedPrice}) held: ${counterHoldReason}`,
                    }
                  : s
              );
              await addLog(
                'Negotiation Reply',
                raw.domainName,
                `Held Stage 2 counteroffer (${extractedPrice}) for manual review: ${counterHoldReason}`
              );
            }
          } else {
            stage3EligibleFromSync.add(raw.siteId);
            nextSites = nextSites.map((s) =>
              s.id === raw.siteId
                ? {
                    ...s,
                    negotiationStage: 'Open for Stage 3' as const,
                    negotiationOutcome: 'Open for Stage 3' as const,
                    negotiationResponse: responseSummary,
                    finalPrice: '',
                    termsOffered: extractedTerms || s.termsOffered,
                    lastIncomingMessageId: raw.messageId,
                    lastReplyDate: raw.receivedAtPKT,
                    remarks: `${s.remarks ? `${s.remarks} · ` : ''}Stage 2 response (${negotiationDecision}) on ${raw.receivedAtPKT} — ready for Stage 3`,
                  }
                : s
            );
            await addLog(
              'Negotiation Reply',
              raw.domainName,
              `Stage 2 ${negotiationDecision} — eligible for Stage 3: ${responseSummary.slice(0, 120)}`
            );
          }
        } else if (
          isResponseToStage3 &&
          classification !== 'Out-of-Office' &&
          classification !== 'Bounced'
        ) {
          const stage1OfferPreserved =
            targetSite?.negotiationOffer ||
            calculateStage1Offer(targetSite?.quotedPrice || '', curPricing).formattedOffer ||
            '';
          const stage2OfferPreserved =
            targetSite?.negotiationStage2Offer ||
            calculateStage2Offer(targetSite?.quotedPrice || '', curPricing).formattedOffer ||
            '';

          if (negotiationDecision === 'Hard Declined') {
            nextSites = nextSites.map((s) =>
              s.id === raw.siteId
                ? {
                    ...s,
                    replyStatus: 'Replied — Declined' as const,
                    negotiationStage: 'Negotiation Rejected' as const,
                    negotiationOutcome: 'Negotiation Rejected' as const,
                    negotiationResponse: responseSummary,
                    optedOut: true,
                    lastIncomingMessageId: raw.messageId,
                    lastReplyDate: raw.receivedAtPKT,
                    remarks: `${s.remarks ? `${s.remarks} · ` : ''}Publisher declined participation after Stage 3 (${raw.receivedAtPKT})`,
                  }
                : s
            );
            await addLog(
              'Negotiation Reply',
              raw.domainName,
              `Publisher declined participation after Stage 3.`
            );
          } else if (negotiationDecision === 'Accepted' && !extractedPrice) {
            const agreedPriorRate = stage2OfferPreserved;
            if (agreedPriorRate) {
              dealConfirmEligibleFromSync.add(raw.siteId);
              dealConfirmReplyMsgIds.set(raw.siteId, raw.messageId);
            }
            nextSites = nextSites.map((s) =>
              s.id === raw.siteId
                ? {
                    ...s,
                    negotiationOffer: stage1OfferPreserved || s.negotiationOffer,
                    negotiationStage2Offer: stage2OfferPreserved || s.negotiationStage2Offer,
                    negotiationStage: 'Awaiting Final Approval' as const,
                    negotiationOutcome: 'Accepted' as const,
                    finalPrice: agreedPriorRate,
                    negotiationResponse: responseSummary,
                    termsOffered: extractedTerms || s.termsOffered,
                    lastIncomingMessageId: raw.messageId,
                    lastReplyDate: raw.receivedAtPKT,
                    remarks: `${s.remarks ? `${s.remarks} · ` : ''}Publisher accepted prior rate (${agreedPriorRate}) in Stage 3 reply (${raw.receivedAtPKT})`,
                  }
                : s
            );
          } else if (extractedPrice) {
            if (canAutoAcceptCounteroffer) {
              dealConfirmEligibleFromSync.add(raw.siteId);
              dealConfirmReplyMsgIds.set(raw.siteId, raw.messageId);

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

              nextSites = nextSites.map((s) =>
                s.id === raw.siteId
                  ? {
                      ...s,
                      negotiationOffer: stage1OfferPreserved || s.negotiationOffer,
                      negotiationStage2Offer: stage2OfferPreserved || s.negotiationStage2Offer,
                      negotiationStage: 'Awaiting Final Approval' as const,
                      negotiationOutcome: 'Accepted' as const,
                      negotiationStage3Rate: extractedPrice,
                      publisherCounteroffer: extractedPrice,
                      finalPrice: extractedPrice,
                      negotiationResponse: responseSummary,
                      termsOffered: extractedTerms || s.termsOffered,
                      lastIncomingMessageId: raw.messageId,
                      lastReplyDate: raw.receivedAtPKT,
                      remarks: `${s.remarks ? `${s.remarks} · ` : ''}Clear Stage 3 counteroffer auto-accepted (${extractedPrice}); Stage 1 (${stage1OfferPreserved || 'N/A'}) & Stage 2 (${stage2OfferPreserved || 'N/A'}) preserved — moving to Deal Confirmation`,
                    }
                  : s
              );
              await addLog(
                'Negotiation Reply',
                raw.domainName,
                `Auto-accepted clear Stage 3 counteroffer (${extractedPrice}). Preserved Stage 1 (${stage1OfferPreserved || 'N/A'}) & Stage 2 (${stage2OfferPreserved || 'N/A'}).`
              );
            } else {
              const evalResult = evaluateStage3Offer(
                targetSite?.quotedPrice || '',
                extractedPrice,
                curPricing.maxNegotiationBudgetPercent
              );
              nextSites = nextSites.map((s) =>
                s.id === raw.siteId
                  ? {
                      ...s,
                      negotiationOffer: stage1OfferPreserved || s.negotiationOffer,
                      negotiationStage2Offer: stage2OfferPreserved || s.negotiationStage2Offer,
                      negotiationStage: 'Manual Review Required' as const,
                      negotiationOutcome: 'Manual Review Required' as const,
                      negotiationStage3Rate: extractedPrice,
                      publisherCounteroffer: extractedPrice,
                      negotiationResponse: responseSummary,
                      finalPrice: '',
                      termsOffered: extractedTerms || s.termsOffered,
                      lastIncomingMessageId: raw.messageId,
                      lastReplyDate: raw.receivedAtPKT,
                      remarks: `${s.remarks ? `${s.remarks} · ` : ''}Stage 3 offer (${extractedPrice}) held: ${counterHoldReason || evalResult.summary}`,
                    }
                  : s
              );
              await addLog(
                'Negotiation Reply',
                raw.domainName,
                `Held Stage 3 counteroffer (${extractedPrice}) for manual review: ${counterHoldReason || evalResult.summary}`
              );
            }
          } else {
            nextSites = nextSites.map((s) =>
              s.id === raw.siteId
                ? {
                    ...s,
                    negotiationStage: 'Manual Review Required' as const,
                    negotiationOutcome: 'Manual Review Required' as const,
                    negotiationResponse: responseSummary,
                    finalPrice: '',
                    termsOffered: extractedTerms || s.termsOffered,
                    lastIncomingMessageId: raw.messageId,
                    lastReplyDate: raw.receivedAtPKT,
                    remarks: `${s.remarks ? `${s.remarks} · ` : ''}Stage 3 reply requires manual review (${raw.receivedAtPKT})`,
                  }
                : s
            );
            await addLog(
              'Negotiation Reply',
              raw.domainName,
              `Stage 3 reply needs manual review: ${responseSummary.slice(0, 120)}`
            );
          }
        } else {
          nextSites = nextSites.map((s) => {
            if (s.id !== raw.siteId) return s;
            const quoteToUse = extractedPrice || s.quotedPrice;
            const stage1 = calculateStage1Offer(quoteToUse, curPricing);
            const stage2 = calculateStage2Offer(quoteToUse, curPricing);
            return {
              ...s,
              language: 'en',
              replyStatus: mappedStatus,
              originalEmailSubject: s.originalEmailSubject || raw.subject || undefined,
              quotedPrice: quoteToUse,
              negotiationOffer: stage1.valid
                ? stage1.formattedOffer
                : s.negotiationOffer || '',
              negotiationStage2Offer: stage2.valid
                ? stage2.formattedOffer
                : s.negotiationStage2Offer || '',
              negotiationStage: s.negotiationStage || 'None',
              negotiationOutcome:
                s.negotiationOutcome ||
                (mappedStatus === 'Replied — Price Quoted'
                  ? ('In Progress' as const)
                  : undefined),
              termsOffered: extractedTerms || s.termsOffered,
              lastIncomingMessageId: raw.messageId,
              lastReplyDate: raw.receivedAtPKT,
              nextFollowUpDate: mappedStatus === 'No Reply' ? s.nextFollowUpDate : '',
              remarks:
                classification === 'Out-of-Office'
                  ? `${s.remarks ? `${s.remarks} · ` : ''}Out-of-Office auto-reply received`
                  : s.remarks,
            };
          });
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

      // Automatic Stage 1 Negotiation when enabled
      let autoStage1Sent = 0;
      if (settingsRef.current.autoNegotiateStage1 && !settingsRef.current.outreachPaused) {
        const autoCandidates = nextSites.filter(
          (s) =>
            !s.optedOut &&
            (!s.negotiationStage || s.negotiationStage === 'None') &&
            s.replyStatus === 'Replied — Price Quoted' &&
            Boolean(s.quotedPrice.trim()) &&
            Boolean(s.gmailThreadId || s.replyThreadId) &&
            calculateStage1Offer(s.quotedPrice, settingsRef.current).valid &&
            isValidOutreachEmail(s.contactEmail).valid &&
            !hasExistingStage1Negotiation(s, draftsRef.current)
        );

        for (const site of autoCandidates) {
          const draft = createStage1NegotiationDraft(site);
          if (!draft) continue;
          setDrafts((prev) => [draft, ...prev]);
          draftsRef.current = [draft, ...draftsRef.current];
          const outcome = await executeSingleDraftSend(draft);
          if (outcome === 'sent') autoStage1Sent++;
          if (outcome === 'stop') break;
        }
      }

      // Automatic Stage 2 Negotiation when enabled
      let autoStage2Sent = 0;
      if (settingsRef.current.autoNegotiateStage2 && !settingsRef.current.outreachPaused) {
        const latestSites = sitesRef.current;
        const stage2Candidates = latestSites.filter(
          (s) =>
            !s.optedOut &&
            !dealConfirmEligibleFromSync.has(s.id) &&
            (isStage2EligibleStage(s) || stage2EligibleFromSync.has(s.id)) &&
            !s.negotiationStage2SentAtPKT &&
            s.negotiationOutcome !== 'Accepted' &&
            !s.finalPrice &&
            s.negotiationStage !== 'Accepted' &&
            s.negotiationStage !== 'Awaiting Final Approval' &&
            s.negotiationStage !== 'Deal Confirmation Queued' &&
            s.negotiationStage !== 'Deal Confirmed' &&
            s.negotiationStage !== 'Manual Review Required' &&
            Boolean(s.quotedPrice.trim()) &&
            Boolean(s.gmailThreadId || s.replyThreadId) &&
            calculateStage2Offer(s.quotedPrice, settingsRef.current).valid &&
            isValidOutreachEmail(s.contactEmail).valid &&
            !hasExistingStage2Negotiation(s, draftsRef.current)
        );

        for (const site of stage2Candidates) {
          const draft = createStage2NegotiationDraft(site);
          if (!draft) continue;
          setDrafts((prev) => [draft, ...prev]);
          draftsRef.current = [draft, ...draftsRef.current];
          const outcome = await executeSingleDraftSend(draft);
          if (outcome === 'sent') autoStage2Sent++;
          if (outcome === 'stop') break;
        }
      }

      // Automatic Stage 3 Best Rate Request when enabled
      let autoStage3Sent = 0;
      if (settingsRef.current.autoNegotiateStage3 && !settingsRef.current.outreachPaused) {
        const latestSites = sitesRef.current;
        const stage3Candidates = latestSites.filter(
          (s) =>
            !s.optedOut &&
            !dealConfirmEligibleFromSync.has(s.id) &&
            (isStage3EligibleStage(s) || stage3EligibleFromSync.has(s.id)) &&
            !s.negotiationStage3SentAtPKT &&
            s.negotiationOutcome !== 'Accepted' &&
            !s.finalPrice &&
            s.negotiationStage !== 'Accepted' &&
            s.negotiationStage !== 'Awaiting Final Approval' &&
            s.negotiationStage !== 'Deal Confirmation Queued' &&
            s.negotiationStage !== 'Deal Confirmed' &&
            Boolean(s.gmailThreadId || s.replyThreadId) &&
            isValidOutreachEmail(s.contactEmail).valid &&
            !hasExistingStage3Negotiation(s, draftsRef.current)
        );

        for (const site of stage3Candidates) {
          const draft = createStage3NegotiationDraft(site);
          if (!draft) continue;
          setDrafts((prev) => [draft, ...prev]);
          draftsRef.current = [draft, ...draftsRef.current];
          const outcome = await executeSingleDraftSend(draft);
          if (outcome === 'sent') autoStage3Sent++;
          if (outcome === 'stop') break;
        }
      }

      // Deal Confirmation Email whenever publisher accepts Stage 1 or Stage 2 price:
      // auto-sends when enabled, or queues immediately for approval/manual send
      let autoDealConfirmedSent = 0;
      let autoDealConfirmedQueued = 0;
      if (dealConfirmEligibleFromSync.size > 0) {
        const latestSites = sitesRef.current;
        const confirmCandidates = latestSites.filter(
          (s) =>
            !s.optedOut &&
            dealConfirmEligibleFromSync.has(s.id) &&
            (s.negotiationStage === 'Awaiting Final Approval' ||
              s.negotiationStage === 'Accepted') &&
            s.negotiationOutcome === 'Accepted' &&
            Boolean(s.finalPrice) &&
            Boolean(s.gmailThreadId || s.replyThreadId) &&
            isValidOutreachEmail(s.contactEmail).valid &&
            !hasExistingDealConfirmation(s, draftsRef.current)
        );

        const shouldAutoSendDeal =
          settingsRef.current.autoDealConfirmation &&
          !settingsRef.current.outreachPaused;

        const queuedSiteIds: string[] = [];
        for (const site of confirmCandidates) {
          const draft = createDealConfirmationDraft(
            site,
            site.finalPrice,
            dealConfirmReplyMsgIds.get(site.id)
          );
          if (!draft) continue;
          setDrafts((prev) => [draft, ...prev]);
          draftsRef.current = [draft, ...draftsRef.current];
          if (shouldAutoSendDeal) {
            const outcome = await executeSingleDraftSend(draft);
            if (outcome === 'sent') {
              autoDealConfirmedSent++;
            } else {
              queuedSiteIds.push(site.id);
              autoDealConfirmedQueued++;
            }
            if (outcome === 'stop') break;
          } else {
            queuedSiteIds.push(site.id);
            autoDealConfirmedQueued++;
          }
        }

        if (queuedSiteIds.length > 0) {
          const queuedSet = new Set(queuedSiteIds);
          const updatedQueuedSites = sitesRef.current.map((s) =>
            queuedSet.has(s.id)
              ? {
                  ...s,
                  negotiationStage: 'Deal Confirmation Queued' as const,
                  dealStatus: 'Deal Confirmation Queued',
                }
              : s
          );
          sitesRef.current = updatedQueuedSites;
          setSites(updatedQueuedSites);
          await syncSitesIfConnected(updatedQueuedSites);
        }
      }

      if (geminiClassifyError) {
        showToast(
          `Synced ${classifiedItems.length} reply message(s), but Gemini classification failed: ${geminiClassifyError}`,
          'error'
        );
      } else if (
        autoStage1Sent > 0 ||
        autoStage2Sent > 0 ||
        autoStage3Sent > 0 ||
        autoDealConfirmedSent > 0 ||
        autoDealConfirmedQueued > 0
      ) {
        const parts: string[] = [];
        if (autoStage1Sent > 0) parts.push(`${autoStage1Sent} Stage 1`);
        if (autoStage2Sent > 0) parts.push(`${autoStage2Sent} Stage 2`);
        if (autoStage3Sent > 0) parts.push(`${autoStage3Sent} Stage 3`);
        if (autoDealConfirmedSent > 0) {
          parts.push(`${autoDealConfirmedSent} Deal Confirmation sent`);
        }
        if (autoDealConfirmedQueued > 0) {
          parts.push(`${autoDealConfirmedQueued} Deal Confirmation queued`);
        }
        showToast(
          `Synced ${classifiedItems.length} reply message(s) — ${parts.join(', ')}.`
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
    (d) => d.approvalStatus === 'Pending Approval'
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
    <div className="flex min-h-screen bg-slate-50 text-slate-900">
      {/* Desktop Sidebar */}
      <aside className="hidden w-64 shrink-0 flex-col border-r border-slate-200 bg-white lg:flex">
        <div className="flex h-16 items-center border-b border-slate-200 px-6">
          <span className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap">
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
                    ? 'bg-blue-50 text-blue-700'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  {item.icon}
                  <span>{item.label}</span>
                </span>
                {item.id === 'outreach' && pendingApprovalCount > 0 && (
                  <span className="font-mono-tabular text-xs font-semibold text-blue-700">
                    {pendingApprovalCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="border-t border-slate-200 p-4 text-xs text-slate-500">
          <p className="font-medium text-slate-700">Asia/Karachi (PKT)</p>
          <p className="mt-1 font-mono-tabular">{nowPKTLabel}</p>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative z-10 flex w-64 flex-col bg-white">
            <div className="flex h-16 items-center justify-between border-b border-slate-200 px-5">
              <span className="font-display text-lg font-bold text-slate-900">
                OutreachDesk
              </span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="rounded p-1 text-slate-500"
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
                      ? 'bg-blue-50 text-blue-700'
                      : 'text-slate-600'
                  }`}
                >
                  {item.icon}
                  <span>{item.label}</span>
                </button>
              ))}
            </nav>
          </aside>
        </div>
      )}

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Workspace Top Bar */}
        <header className="flex h-16 items-center justify-between gap-4 border-b border-slate-200 bg-white px-4 sm:px-6">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="rounded-md p-2 text-slate-600 hover:bg-slate-100 lg:hidden"
              aria-label="Open navigation"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="flex items-center gap-2 text-sm truncate">
              <span className="text-slate-400">Workspace</span>
              <span className="text-slate-300">/</span>
              <h1 className="font-semibold text-slate-900 truncate">
                {activeNavLabel}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {connectedGmail ? (
              <button
                type="button"
                onClick={() => setActiveTab('settings')}
                className="hidden sm:inline-flex items-center gap-2 rounded-md border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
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
                ? 'border-rose-200 bg-rose-50 text-rose-800'
                : 'border-blue-200 bg-blue-50 text-blue-900'
            }`}
          >
            <span>{toast.text}</span>
            <button
              type="button"
              onClick={() => setToast(null)}
              className="ml-4 text-slate-500 hover:text-slate-800"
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
              connectedEmail={connectedGmail}
              hasGmailToken={Boolean(accessToken)}
              draftLoadStatus={draftLoadStatus}
              sentToday={daily.sentToday}
              sendingDraftId={sendingDraftId}
              isSendingQueue={isSendingQueue}
              queueCountdownSec={queueCountdownSec}
              generatingAiDraftId={generatingAiDraftId}
              isGeneratingAiBatch={isGeneratingAiBatch}
              onLoadGmailDraft={handleLoadGmailDraft}
              onUpdateSettings={handleUpdateSettings}
              onGenerateDrafts={handleGenerateDrafts}
              onGenerateAiDrafts={handleGenerateAiDrafts}
              onGenerateAiDraftSingle={handleGenerateAiDraftSingle}
              onUpdateDraft={(draftId, patch) =>
                setDrafts((prev) =>
                  prev.map((d) => (d.id === draftId ? { ...d, ...patch } : d))
                )
              }
              onApproveDraft={(draftId) => {
                setDrafts((prev) =>
                  prev.map((d) =>
                    d.id === draftId ? { ...d, approvalStatus: 'Approved' } : d
                  )
                );
              }}
              onSkipDraft={handleSkipDraft}
              onRetryDraft={handleRetryDraft}
              onSendApprovedSingle={handleSendApprovedSingle}
              onStartPacedQueue={handleStartPacedQueue}
              onStopPacedQueue={() => {
                stopQueueRef.current = true;
              }}
              onRequireSignIn={handleSignIn}
            />
          )}

          {activeTab === 'inbox' && (
            <InboxRepliesView
              sites={sites}
              replies={replies}
              drafts={drafts}
              settings={settings}
              isSyncingReplies={isSyncingReplies}
              connectedEmail={connectedGmail}
              hasGmailToken={Boolean(accessToken)}
              autoNegotiateStage1={settings.autoNegotiateStage1}
              autoNegotiateStage2={settings.autoNegotiateStage2}
              autoNegotiateStage3={settings.autoNegotiateStage3}
              autoDealConfirmation={settings.autoDealConfirmation}
              maxNegotiationBudgetPercent={settings.maxNegotiationBudgetPercent}
              sendingDraftId={sendingDraftId}
              onToggleAutoNegotiate={(enabled) =>
                setSettings((prev) => ({ ...prev, autoNegotiateStage1: enabled }))
              }
              onToggleAutoNegotiateStage2={(enabled) =>
                setSettings((prev) => ({ ...prev, autoNegotiateStage2: enabled }))
              }
              onToggleAutoNegotiateStage3={(enabled) =>
                setSettings((prev) => ({ ...prev, autoNegotiateStage3: enabled }))
              }
              onToggleAutoDealConfirmation={(enabled) =>
                setSettings((prev) => ({ ...prev, autoDealConfirmation: enabled }))
              }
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
              onTestGeminiConnection={(modelOverride) =>
                handleTestGeminiConnection(modelOverride, false)
              }
              onUpdateSettings={handleUpdateSettings}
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
        onConfirm={confirmState.onConfirm}
        onCancel={() => setConfirmState((s) => ({ ...s, open: false }))}
      />
    </div>
  );
}
