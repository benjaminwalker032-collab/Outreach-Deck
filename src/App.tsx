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
} from './services/firebaseAuth.ts';
import {
  appendActivityLogToSheet,
  appendOriginalDataRows,
  readMasterRows,
  syncMasterRowsToSheet,
  writeFinalReportTab,
  type SpreadsheetMetadata,
} from './services/googleSheets.ts';
import {
  fetchThreadReplies,
  findOutreachDraft,
  getGmailProfile,
  sendGmailEmail,
} from './services/gmailService.ts';
import {
  buildFollowUpDraftText,
  computeFinalReport,
  DEFAULT_SETTINGS,
  deduplicateAndBuildRows,
  getDailyStatsPKT,
  personalizeTemplate,
} from './services/outreachUtils.ts';
import { addDaysPKT, formatPKTDateTime } from './shared/timezone.ts';
import { isValidOutreachEmail } from './shared/urlUtils.ts';
import type {
  ActivityLogEntry,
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
}

const DEFAULT_SHEET_CONFIG: SheetConfig = {
  spreadsheetId: '',
  spreadsheetTitle: '',
  sourceTabName: '',
  workingTabName: 'Outreach Master',
  originalDataTabName: 'Original Data',
  finalReportTabName: 'Final Report',
  activityLogTabName: 'Activity Log',
  lastSyncedPKT: '',
};

function loadInitialWorkspace(): PersistedWorkspace {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PersistedWorkspace>;
      return {
        sites: parsed.sites || [],
        originalRows: parsed.originalRows || [],
        drafts: parsed.drafts || [],
        replies: parsed.replies || [],
        activityLog: parsed.activityLog || [],
        settings: { ...DEFAULT_SETTINGS, ...(parsed.settings || {}) },
        sheetConfig: { ...DEFAULT_SHEET_CONFIG, ...(parsed.sheetConfig || {}) },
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
  const [writingReport, setWritingReport] = useState(false);
  const [isResearching, setIsResearching] = useState(false);
  const [researchProgress, setResearchProgress] = useState({
    current: 0,
    total: 0,
    currentDomain: '',
  });
  const stopResearchRef = useRef(false);

  const [draftLoadStatus, setDraftLoadStatus] = useState('');
  const [isSyncingReplies, setIsSyncingReplies] = useState(false);
  const [isSendingQueue, setIsSendingQueue] = useState(false);
  const [queueCountdownSec, setQueueCountdownSec] = useState<number | null>(null);
  const stopQueueRef = useRef(false);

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
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota issues
    }
  }, [sites, originalRows, drafts, replies, activityLog, settings, sheetConfig]);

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

  const handleSignIn = async () => {
    setIsLoggingIn(true);
    try {
      const res = await googleSignIn();
      setAuthUser(res.user);
      setAccessToken(res.accessToken);
      const profile = await getGmailProfile(res.accessToken);
      setConnectedGmail(profile.emailAddress);
      showToast(`Connected Google Workspace as ${profile.emailAddress}`);

      // Automatically attempt to load the user's Gmail draft template
      const draftRes = await findOutreachDraft(
        res.accessToken,
        settings.gmailDraftName
      );
      setDraftLoadStatus(draftRes.message);
      if (draftRes.found && draftRes.subject && draftRes.body) {
        setSettings((prev) => ({
          ...prev,
          englishSubject: draftRes.subject || prev.englishSubject,
          englishBody: draftRes.body || prev.englishBody,
        }));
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
    setSheetConfig((prev) => ({
      ...prev,
      spreadsheetId: meta.spreadsheetId,
      spreadsheetTitle: meta.title,
      workingTabName: workingTab,
      sourceTabName: sourceTab,
    }));

    if (accessToken) {
      try {
        const existingMaster = await readMasterRows(
          accessToken,
          meta.spreadsheetId,
          workingTab
        );
        if (existingMaster.length > 0 && sites.length === 0) {
          setSites(existingMaster);
          showToast(
            `Loaded ${existingMaster.length} row(s) from "${meta.title}" (${workingTab}).`
          );
        }
      } catch {
        // Sheet might be brand new
      }
    }
  };

  const handleImportUrls = async (rawUrls: string[], sourceLabel: string) => {
    const { newSites, originalRows: newOrig, duplicatesCount, invalidCount } =
      deduplicateAndBuildRows(rawUrls, sites, originalRows.length, sourceLabel);

    const updatedSites = [...sites, ...newSites];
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

  const syncSitesIfConnected = async (updatedSites: WebsiteRow[]) => {
    if (!accessToken || !sheetConfig.spreadsheetId) return;
    try {
      const syncedAt = await syncMasterRowsToSheet(
        accessToken,
        sheetConfig.spreadsheetId,
        sheetConfig.workingTabName,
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
    setConfirmState({
      open: true,
      title: 'Sync Master Table to Google Sheet?',
      description: `This will update ${sites.length} row(s) in "${sheetConfig.workingTabName}" inside "${sheetConfig.spreadsheetTitle}". The Original Data tab remains untouched.`,
      confirmLabel: 'Sync to Sheet',
      tone: 'primary',
      onConfirm: async () => {
        setConfirmState((s) => ({ ...s, open: false }));
        setSyncingSheet(true);
        try {
          const syncedAt = await syncMasterRowsToSheet(
            accessToken,
            sheetConfig.spreadsheetId,
            sheetConfig.workingTabName,
            sites
          );
          setSheetConfig((prev) => ({ ...prev, lastSyncedPKT: syncedAt }));
          await addLog(
            'Sheet Sync',
            '',
            `Synced ${sites.length} rows to "${sheetConfig.workingTabName}".`
          );
          showToast(`Synced ${sites.length} row(s) to Google Sheet.`);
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

  const researchOneSite = async (
    site: WebsiteRow,
    tokenForServer: string
  ): Promise<WebsiteRow> => {
    const res = await fetch('/api/research/site', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenForServer}`,
      },
      body: JSON.stringify({ url: site.websiteUrl }),
    });

    if (!res.ok) {
      const errData = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(errData.error || `Research failed (${res.status})`);
    }

    const data = (await res.json()) as {
      websiteUrl: string;
      domainName: string;
      country: string;
      category: string;
      contactEmail: string;
      secondaryEmails: string;
      researchStatus: WebsiteRow['researchStatus'];
      fitScore: WebsiteRow['fitScore'];
      language: WebsiteRow['language'];
      remarks: string;
      researchedAtPKT: string;
    };

    return {
      ...site,
      websiteUrl: data.websiteUrl,
      domainName: data.domainName,
      country: data.country,
      category: data.category,
      contactEmail: data.contactEmail,
      secondaryEmails: data.secondaryEmails,
      researchStatus: data.researchStatus,
      fitScore: data.fitScore,
      language: data.language,
      remarks: data.remarks,
      researchedAtPKT: data.researchedAtPKT,
    };
  };

  const handleResearchSingle = async (site: WebsiteRow) => {
    if (!accessToken) {
      await handleSignIn();
      return;
    }
    setIsResearching(true);
    setResearchProgress({ current: 1, total: 1, currentDomain: site.domainName });
    try {
      const updated = await researchOneSite(site, accessToken);
      const nextSites = sites.map((s) => (s.id === site.id ? updated : s));
      setSites(nextSites);
      await syncSitesIfConnected(nextSites);
      await addLog(
        'Research',
        updated.domainName,
        `Status: ${updated.researchStatus} · Email: ${updated.contactEmail} · Country: ${updated.country}`
      );
      showToast(`Researched ${updated.domainName}: ${updated.researchStatus}`);
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Research failed.',
        'error'
      );
    } finally {
      setIsResearching(false);
    }
  };

  const handleRunResearchBatch = async () => {
    if (!accessToken) {
      await handleSignIn();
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

    let queue = sites.filter((s) => s.researchStatus === 'Pending');
    if (settings.supervisedTestMode) {
      const firstFiveIds = new Set(
        sites.slice(0, settings.supervisedBatchSize).map((s) => s.id)
      );
      queue = queue.filter((s) => firstFiveIds.has(s.id));
    } else {
      queue = queue.slice(0, remainingToday);
    }

    if (queue.length === 0) {
      showToast('No pending websites eligible in current mode.');
      return;
    }

    setActiveTab('research');
    setIsResearching(true);
    stopResearchRef.current = false;

    let workingSites = [...sites];
    for (let i = 0; i < queue.length; i++) {
      if (stopResearchRef.current) break;
      const target = queue[i];
      setResearchProgress({
        current: i + 1,
        total: queue.length,
        currentDomain: target.domainName,
      });

      try {
        const updated = await researchOneSite(target, accessToken);
        workingSites = workingSites.map((s) => (s.id === target.id ? updated : s));
        setSites(workingSites);
        await addLog(
          'Research',
          updated.domainName,
          `Status: ${updated.researchStatus} · Email: ${updated.contactEmail} · Country: ${updated.country}`
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Research error';
        workingSites = workingSites.map((s) =>
          s.id === target.id
            ? {
                ...s,
                researchStatus: 'Needs Manual Research',
                remarks: `Research error: ${msg}`,
              }
            : s
        );
        setSites(workingSites);
      }
    }

    await syncSitesIfConnected(workingSites);
    setIsResearching(false);
    showToast(`Research batch finished (${queue.length} site(s) processed).`);
  };

  const handleUpdateSite = async (siteId: string, patch: Partial<WebsiteRow>) => {
    const nextSites = sites.map((s) => (s.id === siteId ? { ...s, ...patch } : s));
    setSites(nextSites);
    await syncSitesIfConnected(nextSites);
    showToast('Updated website record.');
  };

  const handleManualResolve = async (
    siteId: string,
    email: string,
    country: string,
    category: string
  ) => {
    const validEmail = isValidOutreachEmail(email).valid;
    const nextSites = sites.map((s) =>
      s.id === siteId
        ? {
            ...s,
            contactEmail: email,
            country,
            category,
            researchStatus: validEmail ? ('Researched' as const) : ('Needs Manual Research' as const),
            remarks: `${s.remarks ? `${s.remarks} · ` : ''}Manually verified on ${formatPKTDateTime(new Date())}`,
          }
        : s
    );
    setSites(nextSites);
    await syncSitesIfConnected(nextSites);
    showToast('Saved manual research update.');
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
    if (!connectedGmail) {
      showToast('Connect your Gmail account first before preparing drafts.', 'error');
      return;
    }

    const candidatePool = settings.supervisedTestMode
      ? sites.slice(0, settings.supervisedBatchSize)
      : sites;

    // Track already contacted or queued emails & domains so we NEVER email the same contact twice
    const contactedEmails = new Set<string>();
    const contactedDomains = new Set<string>();
    for (const s of sites) {
      if (s.emailStatus === 'Sent') {
        if (s.contactEmail) contactedEmails.add(s.contactEmail.toLowerCase());
        contactedDomains.add(s.domainName.toLowerCase());
      }
    }
    for (const d of drafts) {
      if (d.approvalStatus !== 'Skipped') {
        contactedEmails.add(d.toEmail.toLowerCase());
        contactedDomains.add(d.domainName.toLowerCase());
      }
    }

    const newDrafts: OutreachDraft[] = [];
    let skippedNoEmail = 0;
    let skippedInvalid = 0;
    const nextSites = [...sites];

    for (let idx = 0; idx < nextSites.length; idx++) {
      const site = nextSites[idx];
      if (!candidatePool.some((c) => c.id === site.id)) continue;
      if (site.researchStatus !== 'Researched') continue;
      if (site.emailStatus !== 'Not Started') continue;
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
        nextSites[idx] = {
          ...site,
          emailStatus: 'Skipped — Invalid Email',
          remarks: `${site.remarks ? `${site.remarks} · ` : ''}Skipped: duplicate contact/domain protection`,
        };
        continue;
      }

      contactedEmails.add(email.toLowerCase());
      contactedDomains.add(site.domainName.toLowerCase());

      const lang = site.language === 'es' ? 'es' : 'en';
      const rawSubject =
        lang === 'es' ? settings.spanishSubject : settings.englishSubject;
      const rawBody = lang === 'es' ? settings.spanishBody : settings.englishBody;

      newDrafts.push({
        id: `draft-${site.id}-${Date.now()}`,
        siteId: site.id,
        domainName: site.domainName,
        toEmail: email,
        country: site.country,
        category: site.category,
        language: lang,
        subject: personalizeTemplate(rawSubject, site, settings, connectedGmail),
        body: personalizeTemplate(rawBody, site, settings, connectedGmail),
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

    showToast(
      `Prepared ${newDrafts.length} draft(s). Skipped ${skippedNoEmail} missing email, ${skippedInvalid} invalid.`
    );
  };

  const executeSingleDraftSend = async (draft: OutreachDraft) => {
    if (!accessToken || !connectedGmail) {
      showToast('Connect your Gmail account before sending.', 'error');
      return;
    }

    const daily = getDailyStatsPKT(sites, activityLog);
    if (daily.sentToday >= settings.dailyEmailLimit) {
      showToast(
        `Daily outreach limit (${settings.dailyEmailLimit}/day PKT) reached.`,
        'error'
      );
      return;
    }

    if (settings.outreachPaused) {
      showToast('Outreach is paused due to bounce rate safety threshold.', 'error');
      return;
    }

    const res = await sendGmailEmail(accessToken, {
      fromEmail: connectedGmail,
      fromName: settings.senderName,
      toEmail: draft.toEmail,
      subject: draft.subject,
      body: draft.body,
      threadId: draft.threadId,
    });

    const nowPKT = formatPKTDateTime(new Date());

    if (res.ok && res.messageId) {
      setDrafts((prev) =>
        prev.map((d) =>
          d.id === draft.id ? { ...d, approvalStatus: 'Sent' } : d
        )
      );

      const nextSites = sites.map((s) => {
        if (s.id !== draft.siteId) return s;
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
          senderAccount: connectedGmail,
          followUpCount: nextFollowCount,
          nextFollowUpDate: nextFollowDate,
        };
      });

      setSites(nextSites);
      await syncSitesIfConnected(nextSites);
      await addLog(
        'Email Sent',
        draft.domainName,
        `Gmail confirmed send to ${draft.toEmail} (Thread ${res.threadId})`
      );
      showToast(`Email sent to ${draft.toEmail}`);
    } else {
      const reason = res.error || 'Unknown Gmail API error';
      setDrafts((prev) =>
        prev.map((d) =>
          d.id === draft.id
            ? { ...d, approvalStatus: 'Failed', errorReason: reason }
            : d
        )
      );
      const nextSites = sites.map((s) =>
        s.id === draft.siteId
          ? {
              ...s,
              emailStatus: 'Failed' as const,
              remarks: `${s.remarks ? `${s.remarks} · ` : ''}Gmail error: ${reason}`,
            }
          : s
      );
      setSites(nextSites);
      await syncSitesIfConnected(nextSites);
      await addLog('Email Failed', draft.domainName, reason);
      showToast(`Failed to send to ${draft.toEmail}: ${reason}`, 'error');
    }
  };

  const handleSendApprovedSingle = (draft: OutreachDraft) => {
    setConfirmState({
      open: true,
      title: `Send email to ${draft.domainName}?`,
      description: `This will send a real email from ${connectedGmail} (${settings.senderName}) to ${draft.toEmail}.`,
      details: [`To: ${draft.toEmail}`, `Subject: ${draft.subject}`],
      confirmLabel: 'Confirm & Send Email',
      tone: 'primary',
      onConfirm: async () => {
        setConfirmState((s) => ({ ...s, open: false }));
        await executeSingleDraftSend(draft);
      },
    });
  };

  const handleStartPacedQueue = () => {
    const approved = drafts.filter((d) => d.approvalStatus === 'Approved');
    if (approved.length === 0) return;

    setConfirmState({
      open: true,
      title: `Start paced Gmail queue for ${approved.length} approved email(s)?`,
      description: `Emails will be sent from ${connectedGmail} with random ${settings.minDelayMinutes}–${settings.maxDelayMinutes} minute gaps, respecting daily limits (${settings.dailyEmailLimit}/day PKT).`,
      details: approved.map((d) => `${d.domainName} -> ${d.toEmail}`),
      confirmLabel: 'Start Paced Sending',
      tone: 'primary',
      onConfirm: async () => {
        setConfirmState((s) => ({ ...s, open: false }));
        setIsSendingQueue(true);
        stopQueueRef.current = false;

        for (let i = 0; i < approved.length; i++) {
          if (stopQueueRef.current) break;
          await executeSingleDraftSend(approved[i]);
          if (i < approved.length - 1 && !stopQueueRef.current) {
            const minSec = settings.minDelayMinutes * 60;
            const maxSec = settings.maxDelayMinutes * 60;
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

        setIsSendingQueue(false);
        setQueueCountdownSec(null);
      },
    });
  };

  const handleSkipDraft = async (draftId: string) => {
    const target = drafts.find((d) => d.id === draftId);
    setDrafts((prev) =>
      prev.map((d) =>
        d.id === draftId ? { ...d, approvalStatus: 'Skipped' } : d
      )
    );
    if (target) {
      const nextSites = sites.map((s) =>
        s.id === target.siteId
          ? {
              ...s,
              emailStatus: 'Pending Manual Action' as const,
              remarks: `${s.remarks ? `${s.remarks} · ` : ''}Draft skipped by user`,
            }
          : s
      );
      setSites(nextSites);
      await addLog('Email Skipped', target.domainName, 'Draft skipped in approval queue.');
    }
  };

  const handleSyncReplies = async () => {
    if (!accessToken || !connectedGmail) {
      await handleSignIn();
      return;
    }

    const sentSites = sites.filter((s) => s.emailStatus === 'Sent' && s.gmailThreadId);
    if (sentSites.length === 0) {
      showToast('No sent Gmail threads to check yet.');
      return;
    }

    setIsSyncingReplies(true);
    try {
      const rawReplies = await fetchThreadReplies(
        accessToken,
        connectedGmail,
        sentSites
      );

      const classifiedItems: GmailReplyItem[] = [];
      let nextSites = [...sites];

      for (const raw of rawReplies) {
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
          }),
        });

        let classification: GmailReplyItem['classification'] = 'Interested';
        let extractedPrice = '';
        let extractedTerms = '';

        if (res.ok) {
          const data = (await res.json()) as {
            classification: GmailReplyItem['classification'];
            extractedPrice: string;
            extractedTerms: string;
          };
          classification = data.classification;
          extractedPrice = data.extractedPrice;
          extractedTerms = data.extractedTerms;
        }

        const numPriceMatch = extractedPrice.replace(/,/g, '.').match(/(\d+(?:\.\d{1,2})?)/);
        classifiedItems.push({
          ...raw,
          classification,
          extractedPrice,
          extractedTerms,
          numericPrice: numPriceMatch ? Number(numPriceMatch[1]) : null,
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

        nextSites = nextSites.map((s) =>
          s.id === raw.siteId
            ? {
                ...s,
                replyStatus: mappedStatus,
                quotedPrice: extractedPrice || s.quotedPrice,
                termsOffered: extractedTerms || s.termsOffered,
                lastReplyDate: raw.receivedAtPKT,
                nextFollowUpDate: mappedStatus === 'No Reply' ? s.nextFollowUpDate : '',
                remarks:
                  classification === 'Out-of-Office'
                    ? `${s.remarks ? `${s.remarks} · ` : ''}Out-of-Office auto-reply received`
                    : s.remarks,
              }
            : s
        );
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
      setSites(nextSites);
      await syncSitesIfConnected(nextSites);
      await addLog(
        'Reply Synced',
        '',
        `Checked ${sentSites.length} thread(s); found ${classifiedItems.length} reply/bounce message(s).`
      );
      showToast(`Synced ${classifiedItems.length} thread reply/bounce message(s).`);
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Reply sync failed.',
        'error'
      );
    } finally {
      setIsSyncingReplies(false);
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
      language: site.language === 'es' ? 'es' : 'en',
      subject: text.subject,
      body: text.body,
      isFollowUp: true,
      followUpNumber,
      threadId: site.gmailThreadId,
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

  const handleToggleFullAutomation = (enableFull: boolean) => {
    if (!enableFull) {
      setSettings((prev) => ({ ...prev, supervisedTestMode: true }));
      addLog('Mode Changed', '', 'Switched to Supervised Test Mode (5 sites).');
      return;
    }
    setConfirmState({
      open: true,
      title: 'Enable Full Outreach Automation?',
      description: `This lifts the 5-site supervised test limit and allows batch research (up to ${settings.dailyResearchLimit}/day) and paced outreach queues (up to ${settings.dailyEmailLimit}/day).`,
      confirmLabel: 'Enable Full Automation',
      tone: 'warning',
      onConfirm: () => {
        setConfirmState((s) => ({ ...s, open: false }));
        setSettings((prev) => ({ ...prev, supervisedTestMode: false }));
        addLog('Mode Changed', '', 'Enabled Full Outreach Automation mode.');
        showToast('Full Outreach Automation enabled.');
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
          <p className="font-medium text-slate-700">
            {settings.supervisedTestMode ? 'Supervised Test Mode' : 'Full Automation'}
          </p>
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
              onNavigate={setActiveTab}
              onOpenImport={() => setImportOpen(true)}
              onRunTestBatch={handleRunResearchBatch}
              onEnableFullAutomation={() => handleToggleFullAutomation(true)}
              onSignIn={handleSignIn}
            />
          )}

          {activeTab === 'websites' && (
            <WebsitesTableView
              sites={sites}
              originalRows={originalRows}
              activityLog={activityLog}
              syncingSheet={syncingSheet}
              onOpenImport={() => setImportOpen(true)}
              onSyncToSheet={handleManualSyncToSheet}
              onUpdateSite={handleUpdateSite}
            />
          )}

          {activeTab === 'research' && (
            <ResearchQueueView
              sites={sites}
              settings={settings}
              isResearching={isResearching}
              researchProgress={researchProgress}
              researchedToday={daily.researchedToday}
              onRunBatch={handleRunResearchBatch}
              onStopBatch={() => {
                stopResearchRef.current = true;
              }}
              onResearchSingle={handleResearchSingle}
              onManualResolve={handleManualResolve}
            />
          )}

          {activeTab === 'outreach' && (
            <EmailOutreachView
              sites={sites}
              drafts={drafts}
              settings={settings}
              connectedEmail={connectedGmail}
              draftLoadStatus={draftLoadStatus}
              sentToday={daily.sentToday}
              isSendingQueue={isSendingQueue}
              queueCountdownSec={queueCountdownSec}
              onLoadGmailDraft={handleLoadGmailDraft}
              onUpdateSettings={(patch) =>
                setSettings((prev) => ({ ...prev, ...patch }))
              }
              onGenerateDrafts={handleGenerateDrafts}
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
              onSendApprovedSingle={handleSendApprovedSingle}
              onStartPacedQueue={handleStartPacedQueue}
              onStopPacedQueue={() => {
                stopQueueRef.current = true;
              }}
              onEnableFullAutomation={() => handleToggleFullAutomation(true)}
              onRequireSignIn={handleSignIn}
            />
          )}

          {activeTab === 'inbox' && (
            <InboxRepliesView
              sites={sites}
              replies={replies}
              isSyncingReplies={isSyncingReplies}
              connectedEmail={connectedGmail}
              onSyncReplies={handleSyncReplies}
              onQueueFollowUp={handleQueueFollowUp}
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
              onUpdateSettings={(patch) =>
                setSettings((prev) => ({ ...prev, ...patch }))
              }
              onUpdateSheetConfig={(patch) =>
                setSheetConfig((prev) => ({ ...prev, ...patch }))
              }
              onSignIn={handleSignIn}
              onSignOut={handleSignOut}
              onToggleMode={handleToggleFullAutomation}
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
