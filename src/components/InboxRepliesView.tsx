import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Check,
  CheckCircle2,
  DollarSign,
  Edit3,
  FilePlus2,
  History,
  Languages,
  Loader2,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldCheck,
  SkipForward,
  Sparkles,
  X,
  XCircle,
} from 'lucide-react';
import { daysBetweenPKT, formatPKTDateTime } from '../shared/timezone.ts';
import {
  buildDealConfirmationEmail,
  buildStage1NegotiationEmail,
  buildStage2NegotiationEmail,
  buildStage3NegotiationEmail,
  calculateStage1Offer,
  calculateStage2Offer,
  evaluateStage3Offer,
} from '../shared/negotiationUtils.ts';
import {
  buildFollowUpDraftText,
  buildSuggestedInboxReplyDraft,
  computeDealStatus,
} from '../services/outreachUtils.ts';
import { extractNumericPrice, isValidOutreachEmail } from '../shared/urlUtils.ts';
import type {
  GmailReplyItem,
  OutreachDraft,
  OutreachSettings,
  WebsiteRow,
} from '../shared/types.ts';

interface InboxRepliesViewProps {
  sites: WebsiteRow[];
  replies: GmailReplyItem[];
  drafts: OutreachDraft[];
  settings: OutreachSettings;
  templateRevision?: number;
  isSyncingReplies: boolean;
  connectedEmail: string | null;
  hasGmailToken: boolean;
  maxNegotiationBudgetPercent: number;
  sendingDraftId: string | null;
  generatingAiDraftId?: string | null;
  hasConnectedSheet: boolean;
  onSyncReplies: () => void;
  onQueueFollowUp: (site: WebsiteRow, followUpNumber: number) => void;
  onQueueStage1Negotiation: (site: WebsiteRow) => void;
  onSendStage1Negotiation: (site: WebsiteRow) => void;
  onRunAutoStage1All: () => void;
  onQueueStage2Negotiation: (site: WebsiteRow) => void;
  onSendStage2Negotiation: (site: WebsiteRow) => void;
  onRunAutoStage2All: () => void;
  onQueueStage3Negotiation: (site: WebsiteRow) => void;
  onSendStage3Negotiation: (site: WebsiteRow) => void;
  onRunAutoStage3All: () => void;
  onQueueDealConfirmation: (site: WebsiteRow, customDealPrice?: string) => void;
  onSendDealConfirmation: (site: WebsiteRow, customDealPrice?: string) => void;
  onRunAutoDealConfirmationAll?: () => void;
  onMarkNegotiationRejected: (site: WebsiteRow) => void;
  onArchiveVerifiedDeal: (site: WebsiteRow) => void;
  onGenerateAiDraftSingle?: (draft: OutreachDraft) => Promise<void> | void;
  onUpdateInboxDraft: (draft: OutreachDraft, patch: Partial<OutreachDraft>) => void;
  onApproveInboxDraft: (draft: OutreachDraft) => void;
  onSendInboxDraftNow: (draft: OutreachDraft) => void;
  onSkipInboxDraft: (draft: OutreachDraft) => void;
  onRestoreInboxDraft: (draftId: string) => void;
  onTranslateReplyToEnglish?: (reply: GmailReplyItem) => Promise<void> | void;
  translatingReplyId?: string | null;
  onRequireSignIn: () => void;
}

export const InboxRepliesView: React.FC<InboxRepliesViewProps> = ({
  sites,
  replies,
  drafts,
  settings,
  templateRevision = 0,
  isSyncingReplies,
  connectedEmail,
  hasGmailToken,
  maxNegotiationBudgetPercent,
  sendingDraftId,
  generatingAiDraftId = null,
  hasConnectedSheet,
  onSyncReplies,
  onRunAutoStage1All,
  onRunAutoStage2All,
  onRunAutoStage3All,
  onRunAutoDealConfirmationAll,
  onMarkNegotiationRejected,
  onArchiveVerifiedDeal,
  onGenerateAiDraftSingle,
  onUpdateInboxDraft,
  onApproveInboxDraft,
  onSendInboxDraftNow,
  onSkipInboxDraft,
  onRestoreInboxDraft,
  onTranslateReplyToEnglish,
  translatingReplyId = null,
  onRequireSignIn,
}) => {
  const [subTab, setSubTab] = useState<'all' | 'negotiation' | 'followups'>('all');
  const [dealPriceInputs, setDealPriceInputs] = useState<Record<string, string>>({});
  const [historySiteId, setHistorySiteId] = useState<string | null>(null);
  const [archivingSiteId, setArchivingSiteId] = useState<string | null>(null);
  const [editingDraftId, setEditingDraftId] = useState<string | null>(null);
  const [expandedOriginalReplyIds, setExpandedOriginalReplyIds] = useState<Record<string, boolean>>({});
  const [expandedOriginalHistoryIds, setExpandedOriginalHistoryIds] = useState<Record<string, boolean>>({});

  const stage1Pct = settings.stage1Percent ?? 20;
  const stage2Pct = settings.stage2Percent ?? 35;

  const isArchivedSite = (s: WebsiteRow) =>
    s.negotiationStage === 'Spreadsheet Archived' ||
    Boolean(s.spreadsheetVerifiedAtPKT);

  const archivedDealsCount = useMemo(
    () => sites.filter((s) => isArchivedSite(s)).length,
    [sites]
  );

  const activeReplies = useMemo(() => {
    const archivedIds = new Set(sites.filter((s) => isArchivedSite(s)).map((s) => s.id));
    return replies.filter((r) => !archivedIds.has(r.siteId));
  }, [replies, sites]);

  const historySite = useMemo(
    () => (historySiteId ? sites.find((s) => s.id === historySiteId) || null : null),
    [historySiteId, sites]
  );

  const negotiationQueue = useMemo(() => {
    const fitRank: Record<string, number> = {
      'High-Fit': 3,
      'Medium-Fit': 2,
      Unscored: 1,
      'Low-Fit': 0,
    };
    return sites
      .filter(
        (s) =>
          !isArchivedSite(s) &&
          (s.replyStatus === 'Replied — Price Quoted' ||
            Boolean(s.quotedPrice.trim()) ||
            (Boolean(s.negotiationStage) && s.negotiationStage !== 'None'))
      )
      .map((s) => ({
        site: s,
        numericPrice: extractNumericPrice(s.quotedPrice),
      }))
      .sort((a, b) => {
        if (a.numericPrice !== null && b.numericPrice !== null) {
          if (a.numericPrice !== b.numericPrice) return a.numericPrice - b.numericPrice;
        } else if (a.numericPrice !== null) {
          return -1;
        } else if (b.numericPrice !== null) {
          return 1;
        }
        return (fitRank[b.site.fitScore] || 0) - (fitRank[a.site.fitScore] || 0);
      });
  }, [sites]);

  const stage1PendingCount = useMemo(
    () =>
      negotiationQueue.filter(
        ({ site }) =>
          (!site.negotiationStage || site.negotiationStage === 'None') &&
          !site.optedOut &&
          Boolean(site.gmailThreadId || site.replyThreadId) &&
          calculateStage1Offer(site.quotedPrice, settings).valid &&
          isValidOutreachEmail(site.contactEmail).valid
      ).length,
    [negotiationQueue, settings]
  );

  const stage2PendingCount = useMemo(
    () =>
      negotiationQueue.filter(
        ({ site }) =>
          !site.negotiationStage2SentAtPKT &&
          site.negotiationOutcome !== 'Accepted' &&
          !site.finalPrice &&
          (site.negotiationStage === 'Awaiting Publisher Response' ||
            site.negotiationStage === 'Counteroffer Received' ||
            site.negotiationStage === 'Stage 1 — Response Received') &&
          !site.optedOut &&
          Boolean(site.gmailThreadId || site.replyThreadId) &&
          calculateStage2Offer(site.quotedPrice, settings).valid &&
          isValidOutreachEmail(site.contactEmail).valid
      ).length,
    [negotiationQueue, settings]
  );

  const stage3PendingCount = useMemo(
    () =>
      negotiationQueue.filter(
        ({ site }) =>
          !site.negotiationStage3SentAtPKT &&
          site.negotiationOutcome !== 'Accepted' &&
          !site.finalPrice &&
          site.negotiationStage !== 'Accepted' &&
          site.negotiationStage !== 'Deal Confirmed' &&
          site.negotiationStage !== 'Awaiting Final Approval' &&
          site.negotiationStage !== 'Deal Confirmation Queued' &&
          site.negotiationStage !== 'Negotiation Rejected' &&
          (site.negotiationStage === 'Open for Stage 3' ||
            (Boolean(site.negotiationStage2SentAtPKT) &&
              (site.negotiationStage === 'Awaiting Publisher Response' ||
                site.negotiationStage === 'Counteroffer Received'))) &&
          !site.optedOut &&
          Boolean(site.gmailThreadId || site.replyThreadId) &&
          isValidOutreachEmail(site.contactEmail).valid
      ).length,
    [negotiationQueue]
  );

  const dealConfirmPendingCount = useMemo(
    () =>
      negotiationQueue.filter(
        ({ site }) =>
          !site.optedOut &&
          !site.dealConfirmedAtPKT &&
          site.negotiationStage !== 'Deal Confirmed' &&
          site.negotiationStage !== 'Negotiation Rejected' &&
          (site.negotiationStage === 'Awaiting Final Approval' ||
            site.negotiationStage === 'Accepted' ||
            site.negotiationStage === 'Deal Confirmation Queued' ||
            site.negotiationOutcome === 'Accepted') &&
          Boolean(
            (
              site.finalPrice ||
              site.negotiationStage2Offer ||
              site.negotiationOffer ||
              ''
            ).trim()
          ) &&
          Boolean(site.gmailThreadId || site.replyThreadId) &&
          isValidOutreachEmail(site.contactEmail).valid
      ).length,
    [negotiationQueue]
  );

  const followUpCandidates = useMemo(() => {
    return sites
      .filter(
        (s) =>
          !isArchivedSite(s) &&
          s.emailStatus === 'Sent' &&
          s.replyStatus === 'No Reply' &&
          !s.optedOut &&
          s.followUpCount < 2 &&
          Boolean(s.emailSentDate)
      )
      .map((s) => {
        const elapsedDays = daysBetweenPKT(s.emailSentDate);
        const targetFollowUp = s.followUpCount === 0 ? 1 : 2;
        const requiredDays = targetFollowUp === 1 ? 5 : 10;
        return {
          site: s,
          elapsedDays,
          targetFollowUp,
          due: elapsedDays >= requiredDays,
          requiredDays,
        };
      })
      .sort((a, b) => b.elapsedDays - a.elapsedDays);
  }, [sites]);

  const getStageBadgeClass = (stage: string) => {
    if (
      stage === 'Deal Confirmed' ||
      stage === 'Accepted' ||
      stage === 'Negotiation Completed' ||
      stage === 'Finalized'
    ) {
      return 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300';
    }
    if (
      stage.startsWith('Stage 1 — Offer Sent') ||
      stage.startsWith('Stage 1 — Initial Offer Sent') ||
      stage.startsWith('Stage 2 — Offer Sent') ||
      stage.startsWith('Stage 2 — Second Offer Sent') ||
      stage === 'Stage 3 — Best Rate Requested'
    ) {
      return 'bg-blue-50 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300';
    }
    if (
      stage === 'Awaiting Publisher Response' ||
      stage === 'Counteroffer Received' ||
      stage === 'Awaiting Final Approval' ||
      stage === 'Stage 1 — Response Received' ||
      stage === 'Stage 1 — Initial Offer Queued' ||
      stage === 'Stage 2 — Second Offer Queued' ||
      stage === 'Stage 3 — Best Rate Queued' ||
      stage === 'Deal Confirmation Queued' ||
      stage === 'Open for Stage 3'
    ) {
      return 'bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300';
    }
    if (
      stage === 'Negotiation Rejected' ||
      stage === 'Manual Review Required' ||
      stage === 'Not Completed'
    ) {
      return 'bg-rose-50 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300';
    }
    return 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300';
  };

  const getProposedDealPrice = (site: WebsiteRow): string => {
    if (dealPriceInputs[site.id] !== undefined) {
      return dealPriceInputs[site.id];
    }
    return (
      site.finalPrice ||
      site.negotiationStage3Rate ||
      site.publisherCounteroffer ||
      (site.negotiationOutcome === 'Accepted'
        ? site.negotiationStage2Offer || site.negotiationOffer || ''
        : '') ||
      ''
    );
  };

  const resolveReplySuggestedDraft = (
    reply: GmailReplyItem,
    site: WebsiteRow | undefined
  ): OutreachDraft | null => {
    const exactDraft = drafts.find((d) => d.replyMessageId === reply.messageId);
    if (exactDraft) return exactDraft;

    const computed = buildSuggestedInboxReplyDraft(
      reply,
      site,
      settings,
      connectedEmail || ''
    );
    if (!computed) return null;

    if (computed.isNegotiation && computed.negotiationStage) {
      const existingNegDraft = drafts.find(
        (d) =>
          d.siteId === reply.siteId &&
          d.isNegotiation &&
          d.negotiationStage === computed.negotiationStage &&
          d.approvalStatus !== 'Sent'
      );
      if (existingNegDraft) return existingNegDraft;
    }

    return computed;
  };

  const resolveFollowUpSuggestedDraft = (
    site: WebsiteRow,
    targetFollowUp: number
  ): OutreachDraft => {
    const existing = drafts.find(
      (d) =>
        d.siteId === site.id &&
        d.isFollowUp &&
        d.followUpNumber === targetFollowUp
    );
    if (existing) return existing;

    const text = buildFollowUpDraftText(
      site,
      targetFollowUp,
      settings,
      connectedEmail || ''
    );
    return {
      id: `inbox-fu-${site.id}-${targetFollowUp}`,
      siteId: site.id,
      domainName: site.domainName,
      toEmail: site.contactEmail,
      country: site.country,
      category: site.category,
      language: 'en',
      subject: text.subject,
      body: text.body,
      isFollowUp: true,
      followUpNumber: targetFollowUp,
      threadId: site.replyThreadId || site.gmailThreadId || undefined,
      suggestionKind: 'followup',
      approvalStatus: 'Pending Approval',
      createdAtPKT: formatPKTDateTime(new Date()),
    };
  };

  const resolveNegotiationSuggestedDraft = (
    site: WebsiteRow,
    stageNum: 1 | 2 | 3 | 4,
    proposedDealPrice?: string
  ): OutreachDraft | null => {
    const existing = drafts.find(
      (d) =>
        d.siteId === site.id &&
        d.isNegotiation &&
        d.negotiationStage === stageNum &&
        d.approvalStatus !== 'Sent'
    );
    if (existing) {
      if (
        stageNum === 4 &&
        !existing.isEdited &&
        proposedDealPrice &&
        proposedDealPrice.trim() &&
        proposedDealPrice.trim() !== (existing.dealPrice || '').trim()
      ) {
        const updatedEmail = buildDealConfirmationEmail(
          proposedDealPrice.trim(),
          site.domainName,
          settings.senderName,
          site.originalEmailSubject,
          {
            templateSubject: settings.dealConfirmationSubject,
            templateBody: settings.dealConfirmationBody,
            siteName: site.siteName,
            quotedPrice: site.quotedPrice,
            stage1Offer: site.negotiationOffer,
            stage2Offer: site.negotiationStage2Offer,
            senderCompany: settings.senderCompany,
            senderEmail: connectedEmail || '',
          }
        );
        return {
          ...existing,
          dealPrice: proposedDealPrice.trim(),
          negotiationOffer: proposedDealPrice.trim(),
          subject: updatedEmail.subject,
          body: updatedEmail.body,
        };
      }
      return existing;
    }

    const threadId = site.replyThreadId || site.gmailThreadId || undefined;
    const nowPKT = formatPKTDateTime(new Date());

    if (stageNum === 1) {
      const offer = calculateStage1Offer(site.quotedPrice, settings);
      if (!offer.valid) return null;
      const email = buildStage1NegotiationEmail(
        offer.formattedOffer,
        settings.senderName,
        site.originalEmailSubject,
        {
          templateSubject: settings.stage1Subject,
          templateBody: settings.stage1Body,
          domainName: site.domainName,
          siteName: site.siteName,
          quotedPrice: site.quotedPrice,
          senderCompany: settings.senderCompany,
          senderEmail: connectedEmail || '',
        }
      );
      return {
        id: `inbox-neg-s1-${site.id}`,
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
        threadId,
        suggestionKind: 'negotiation',
        approvalStatus: 'Pending Approval',
        createdAtPKT: nowPKT,
      };
    }

    if (stageNum === 2) {
      const offer = calculateStage2Offer(site.quotedPrice, settings);
      if (!offer.valid) return null;
      const email = buildStage2NegotiationEmail(
        offer.formattedOffer,
        settings.senderName,
        site.originalEmailSubject,
        {
          templateSubject: settings.stage2Subject,
          templateBody: settings.stage2Body,
          domainName: site.domainName,
          siteName: site.siteName,
          quotedPrice: site.quotedPrice,
          stage1Offer: site.negotiationOffer,
          senderCompany: settings.senderCompany,
          senderEmail: connectedEmail || '',
        }
      );
      return {
        id: `inbox-neg-s2-${site.id}`,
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
        threadId,
        suggestionKind: 'negotiation',
        approvalStatus: 'Pending Approval',
        createdAtPKT: nowPKT,
      };
    }

    if (stageNum === 3) {
      const email = buildStage3NegotiationEmail(
        settings.senderName,
        site.originalEmailSubject,
        {
          templateSubject: settings.stage3Subject,
          templateBody: settings.stage3Body,
          domainName: site.domainName,
          siteName: site.siteName,
          quotedPrice: site.quotedPrice,
          stage1Offer: site.negotiationOffer,
          stage2Offer: site.negotiationStage2Offer,
          senderCompany: settings.senderCompany,
          senderEmail: connectedEmail || '',
        }
      );
      return {
        id: `inbox-neg-s3-${site.id}`,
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
        threadId,
        suggestionKind: 'negotiation',
        approvalStatus: 'Pending Approval',
        createdAtPKT: nowPKT,
      };
    }

    const cleanPrice = (proposedDealPrice || site.finalPrice || '').trim();
    if (!cleanPrice) return null;
    const email = buildDealConfirmationEmail(
      cleanPrice,
      site.domainName,
      settings.senderName,
      site.originalEmailSubject,
      {
        templateSubject: settings.dealConfirmationSubject,
        templateBody: settings.dealConfirmationBody,
        siteName: site.siteName,
        quotedPrice: site.quotedPrice,
        stage1Offer: site.negotiationOffer,
        stage2Offer: site.negotiationStage2Offer,
        senderCompany: settings.senderCompany,
        senderEmail: connectedEmail || '',
      }
    );
    return {
      id: `inbox-neg-s4-${site.id}`,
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
      threadId,
      suggestionKind: 'negotiation',
      approvalStatus: 'Pending Approval',
      createdAtPKT: nowPKT,
    };
  };

  const getSuggestedDraftLabel = (draft: OutreachDraft): string => {
    if (draft.isNegotiation) {
      const st = draft.negotiationStage || 1;
      if (st === 4) {
        return `Deal Confirmation (${draft.dealPrice || draft.negotiationOffer || 'Agreed'})`;
      }
      if (st === 3) return 'Stage 3 — Best Rate Request';
      if (st === 2) return `Stage 2 — ${stage2Pct}% Offer (${draft.negotiationOffer || ''})`;
      return `Stage 1 — ${stage1Pct}% Offer (${draft.negotiationOffer || ''})`;
    }
    if (draft.isFollowUp) {
      return `Follow-Up #${draft.followUpNumber}`;
    }
    return 'Reply — Request Rates & Guidelines';
  };

  const renderSuggestedDraftBox = (draft: OutreachDraft) => {
    const isEditing = editingDraftId === draft.id;
    const isSendingThis = sendingDraftId === draft.id;
    const isGeneratingThis = generatingAiDraftId === draft.id;
    const isSkipped = draft.approvalStatus === 'Skipped';
    const isSent = draft.approvalStatus === 'Sent';

    return (
      <div
        key={`${draft.id}-tpl-${templateRevision}`}
        className="mt-4 rounded-lg border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-700 dark:bg-slate-800/50"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/80 pb-3 dark:border-slate-700">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-semibold text-slate-900 dark:text-slate-100">
              Suggested Email Response
            </span>
            <span className="rounded bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-blue-800 dark:bg-blue-950/60 dark:text-blue-300">
              {getSuggestedDraftLabel(draft)}
            </span>
            {draft.isGeminiGenerated && (
              <span className="rounded bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300">
                Gemini Draft
              </span>
            )}
            <span
              className={`rounded px-2 py-0.5 text-[11px] font-medium ${
                draft.approvalStatus === 'Approved' || draft.approvalStatus === 'Sent'
                  ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                  : draft.approvalStatus === 'Failed'
                    ? 'bg-rose-50 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300'
                    : draft.approvalStatus === 'Skipped'
                      ? 'bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-300'
                      : 'bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
              }`}
            >
              {draft.approvalStatus === 'Approved' && draft.queuedForAutoSend
                ? `Approved · Auto-Send Queue${draft.scheduledForPKT ? ` (${draft.scheduledForPKT})` : ''}`
                : draft.approvalStatus}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {isSent ? (
              <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                <CheckCircle2 className="h-3.5 w-3.5" />
                Sent to {draft.toEmail}
              </span>
            ) : isSkipped ? (
              <button
                type="button"
                onClick={() => onRestoreInboxDraft(draft.id)}
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Restore Suggestion
              </button>
            ) : (
              <>
                {onGenerateAiDraftSingle && (
                  <button
                    type="button"
                    disabled={isGeneratingThis || isSendingThis}
                    onClick={() => onGenerateAiDraftSingle(draft)}
                    title="Generate or refine draft using Gemini AI and latest saved templates (never auto-sends)"
                    className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-medium text-blue-800 hover:bg-blue-100 disabled:opacity-50 whitespace-nowrap dark:border-blue-800/80 dark:bg-blue-950/60 dark:text-blue-300 dark:hover:bg-blue-950"
                  >
                    {isGeneratingThis ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5" />
                    )}
                    {isGeneratingThis ? 'Generating...' : 'Generate with Gemini'}
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setEditingDraftId(isEditing ? null : draft.id)}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                >
                  <Edit3 className="h-3.5 w-3.5" />
                  {isEditing ? 'Done Editing' : 'Edit Mail'}
                </button>

                {(draft.approvalStatus === 'Pending Approval' ||
                  draft.approvalStatus === 'Draft') && (
                  <button
                    type="button"
                    onClick={() => onApproveInboxDraft(draft)}
                    className="inline-flex items-center gap-1 rounded-md border border-emerald-700 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-800 hover:bg-emerald-100 whitespace-nowrap dark:border-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 dark:hover:bg-emerald-950"
                  >
                    <Check className="h-3.5 w-3.5" />
                    Approve
                  </button>
                )}

                <button
                  type="button"
                  disabled={settings.outreachPaused || isSendingThis || Boolean(sendingDraftId && !isSendingThis)}
                  onClick={() =>
                    !connectedEmail || !hasGmailToken
                      ? onRequireSignIn()
                      : onSendInboxDraftNow(draft)
                  }
                  className="inline-flex items-center gap-1 rounded-md bg-blue-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
                >
                  {isSendingThis ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Send className="h-3.5 w-3.5" />
                  )}
                  {isSendingThis
                    ? 'Sending...'
                    : !connectedEmail || !hasGmailToken
                      ? 'Authorize & Send'
                      : 'Send Now'}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    if (isEditing) setEditingDraftId(null);
                    onSkipInboxDraft(draft);
                  }}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 whitespace-nowrap dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
                >
                  <SkipForward className="h-3.5 w-3.5" />
                  Skip
                </button>
              </>
            )}
          </div>
        </div>

        {draft.errorReason && !isSent && !isSkipped && (
          <p className="mt-2 text-xs font-medium text-rose-700 dark:text-rose-400">
            Error: {draft.errorReason}
          </p>
        )}

        {isSkipped ? (
          <p className="mt-2.5 text-xs text-slate-500 dark:text-slate-400">
            Ignored without sending. Click Restore Suggestion if you want to customize or send it later.
          </p>
        ) : isEditing ? (
          <div className="mt-3 space-y-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                To Email
              </label>
              <input
                type="email"
                value={draft.toEmail}
                onChange={(e) =>
                  onUpdateInboxDraft(draft, { toEmail: e.target.value })
                }
                className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 font-mono-tabular text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Subject
              </label>
              <input
                type="text"
                value={draft.subject}
                onChange={(e) =>
                  onUpdateInboxDraft(draft, { subject: e.target.value })
                }
                className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Body
              </label>
              <textarea
                rows={8}
                value={draft.body}
                onChange={(e) =>
                  onUpdateInboxDraft(draft, { body: e.target.value })
                }
                className="mt-1 w-full rounded-md border border-slate-200 bg-white p-3 text-xs leading-relaxed text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>
          </div>
        ) : (
          <div className="mt-3">
            <p className="text-xs text-slate-600 dark:text-slate-400">
              <span className="font-medium text-slate-800 dark:text-slate-200">To:</span>{' '}
              <span className="font-mono-tabular">{draft.toEmail}</span> ·{' '}
              <span className="font-medium text-slate-800 dark:text-slate-200">Subject:</span>{' '}
              {draft.subject}
            </p>
            <pre className="mt-2 whitespace-pre-wrap rounded-md border border-slate-200 bg-white p-3.5 font-sans text-xs leading-relaxed text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200">
              {draft.body}
            </pre>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <div>
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Inbox, Replies & Follow-Ups
          </h2>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            Reads Gmail outreach threads, classifies replies, manages 3-stage in-thread price negotiations + Deal Confirmation, and tracks 5/10-day PKT follow-ups.
          </p>
        </div>

        {!connectedEmail || !hasGmailToken ? (
          <button
            type="button"
            onClick={onRequireSignIn}
            className="rounded-md bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap"
          >
            {connectedEmail ? 'Authorize Gmail to Sync' : 'Connect Gmail to Sync'}
          </button>
        ) : (
          <button
            type="button"
            disabled={isSyncingReplies}
            onClick={onSyncReplies}
            className="inline-flex items-center gap-2 rounded-md bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isSyncingReplies ? 'animate-spin' : ''}`} />
            {isSyncingReplies ? 'Syncing Gmail...' : 'Sync Gmail Replies'}
          </button>
        )}
      </div>

      {archivedDealsCount > 0 && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-900 dark:border-emerald-800/80 dark:bg-emerald-950/50 dark:text-emerald-200">
          <div className="flex items-center gap-2">
            <Archive className="h-4 w-4 shrink-0 text-emerald-700 dark:text-emerald-400" />
            <span>
              <strong>{archivedDealsCount}</strong> finalized deal(s) have been verified in Google Sheets (Final Results &amp; Outreach Master) and safely removed from active negotiations. Email threads remain saved in Gmail and spreadsheet records remain permanently preserved.
            </span>
          </div>
        </div>
      )}

      {/* Sub-tabs */}
      <div className="flex flex-wrap gap-1 rounded-lg border border-slate-200 bg-white p-1.5 dark:border-slate-800 dark:bg-slate-900">
        <button
          type="button"
          onClick={() => setSubTab('all')}
          className={`rounded-md px-3.5 py-2 text-xs font-medium whitespace-nowrap ${
            subTab === 'all'
              ? 'bg-slate-900 text-white dark:bg-blue-600 dark:text-white'
              : 'text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200'
          }`}
        >
          Classified Replies ({activeReplies.length})
        </button>
        <button
          type="button"
          onClick={() => setSubTab('negotiation')}
          className={`rounded-md px-3.5 py-2 text-xs font-medium whitespace-nowrap ${
            subTab === 'negotiation'
              ? 'bg-slate-900 text-white dark:bg-blue-600 dark:text-white'
              : 'text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200'
          }`}
        >
          Active Negotiations ({negotiationQueue.length})
        </button>
        <button
          type="button"
          onClick={() => setSubTab('followups')}
          className={`rounded-md px-3.5 py-2 text-xs font-medium whitespace-nowrap ${
            subTab === 'followups'
              ? 'bg-slate-900 text-white dark:bg-blue-600 dark:text-white'
              : 'text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200'
          }`}
        >
          Follow-Up Suggestions ({followUpCandidates.filter((f) => f.due).length} due)
        </button>
      </div>

      {subTab === 'all' && (
        <div className="rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          {activeReplies.length === 0 ? (
            <div className="px-6 py-12 text-center">
              <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                No active publisher replies synced yet
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Click Sync Gmail Replies after sending outreach emails to inspect threads and classify responses.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {activeReplies.map((r) => {
                const matchedSite = sites.find((s) => s.id === r.siteId);
                const suggestedDraft = resolveReplySuggestedDraft(r, matchedSite);

                return (
                  <div key={r.messageId} className="p-6">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 text-sm">
                        <span className="font-semibold text-slate-900 dark:text-slate-100">
                          {r.domainName}
                        </span>
                        <span className="text-slate-400 dark:text-slate-500">·</span>
                        <span className="font-mono-tabular text-xs text-slate-600 dark:text-slate-400">
                          {r.fromEmail}
                        </span>
                        <span className="text-slate-400 dark:text-slate-500">·</span>
                        <span
                          className={`text-xs font-medium ${
                            r.classification === 'Interested' ||
                            r.classification === 'Price Quoted'
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : r.classification === 'Bounced' ||
                                  r.classification === 'Declined'
                                ? 'text-rose-700 dark:text-rose-400'
                                : 'text-amber-700 dark:text-amber-400'
                          }`}
                        >
                          {r.classification}
                        </span>
                        {r.matchType && r.matchType !== 'Thread Reply' && (
                          <span className="rounded bg-blue-50 px-2 py-0.5 text-[10px] font-medium text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                            {r.matchType}
                          </span>
                        )}
                        {r.detectedLanguage && (
                          <span className="rounded bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                            Language: {r.detectedLanguage}
                          </span>
                        )}
                        {r.recommendedNextStage && r.recommendedNextStage !== 'none' && (
                          <span className="rounded bg-indigo-50 px-2 py-0.5 text-[10px] font-medium text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300">
                            Recommended:{' '}
                            {r.recommendedNextStage === 'deal_confirmation'
                              ? 'Deal Confirmation'
                              : r.recommendedNextStage === 'stage_1'
                                ? 'Stage 1'
                                : r.recommendedNextStage === 'stage_2'
                                  ? 'Stage 2'
                                  : r.recommendedNextStage === 'stage_3'
                                    ? 'Stage 3'
                                    : r.recommendedNextStage === 'reply_rates'
                                      ? 'Ask Rates'
                                      : r.recommendedNextStage === 'manual_review'
                                        ? 'Manual Review'
                                        : r.recommendedNextStage}
                          </span>
                        )}
                        {(r.requiresManualReview || r.isUncertain) && (
                          <span className="rounded bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                            Manual Review Required
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {onTranslateReplyToEnglish && (
                          <button
                            type="button"
                            disabled={translatingReplyId === r.messageId}
                            onClick={() => onTranslateReplyToEnglish(r)}
                            className="inline-flex items-center gap-1 rounded border border-blue-200 bg-blue-50 px-2.5 py-0.5 text-[11px] font-medium text-blue-800 hover:bg-blue-100 disabled:opacity-50 whitespace-nowrap dark:border-blue-800/80 dark:bg-blue-950/60 dark:text-blue-300 dark:hover:bg-blue-950"
                          >
                            {translatingReplyId === r.messageId ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Languages className="h-3 w-3" />
                            )}
                            {translatingReplyId === r.messageId
                              ? 'Translating...'
                              : r.translatedBodyEn
                                ? 'Re-translate to English'
                                : 'Translate to English'}
                          </button>
                        )}
                        {matchedSite && (
                          <button
                            type="button"
                            onClick={() => setHistorySiteId(matchedSite.id)}
                            className="inline-flex items-center gap-1 rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                          >
                            <History className="h-3 w-3" />
                            History ({matchedSite.emailHistory?.length || 0})
                          </button>
                        )}
                        <span className="font-mono-tabular text-xs text-slate-500 dark:text-slate-400">
                          {r.receivedAtPKT}
                        </span>
                      </div>
                    </div>
                    {(() => {
                      const hasTranslation = Boolean(r.translatedBodyEn && r.translatedBodyEn.trim());
                      const showOrig = Boolean(expandedOriginalReplyIds[r.messageId]);
                      const primarySubject = hasTranslation
                        ? r.translatedSubjectEn || r.subject
                        : r.subject;
                      const primaryBody = hasTranslation ? r.translatedBodyEn! : r.bodyText;

                      return (
                        <>
                          <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
                            <p className="text-xs font-medium text-slate-800 dark:text-slate-200">
                              {primarySubject}
                            </p>
                            {hasTranslation && (
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedOriginalReplyIds((prev) => ({
                                    ...prev,
                                    [r.messageId]: !prev[r.messageId],
                                  }))
                                }
                                className="inline-flex items-center gap-1 rounded border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                              >
                                <Languages className="h-3 w-3" />
                                {showOrig
                                  ? 'Hide Original Message'
                                  : `View Original Message${r.detectedLanguage ? ` (${r.detectedLanguage})` : ''}`}
                              </button>
                            )}
                          </div>

                          {r.replyAnalysisSummary && (
                            <div className="mt-2 flex items-start gap-1.5 rounded-md border border-blue-100 bg-blue-50/70 px-3 py-2 text-xs text-blue-950 dark:border-blue-800/80 dark:bg-blue-950/40 dark:text-blue-200">
                              <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-blue-700 dark:text-blue-400" />
                              <span>
                                <strong className="font-semibold">Gemini Reply Analysis:</strong>{' '}
                                {r.replyAnalysisSummary}
                              </span>
                            </div>
                          )}

                          {(r.requiresManualReview || r.isUncertain) && (
                            <div className="mt-2 flex items-start gap-1.5 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950 dark:border-amber-800/80 dark:bg-amber-950/40 dark:text-amber-200">
                              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700 dark:text-amber-400" />
                              <span>
                                <strong className="font-semibold">Manual Review Required:</strong>{' '}
                                {r.manualReviewReason ||
                                  'This reply includes questions, unrelated details, or uncertain pricing. Review and edit the suggested response before approving or sending.'}
                              </span>
                            </div>
                          )}

                          {hasTranslation ? (
                            <div className="mt-2 rounded-md border border-emerald-200 bg-emerald-50/40 p-3 text-xs text-slate-800 dark:border-emerald-800/70 dark:bg-emerald-950/30 dark:text-slate-200">
                              <p className="text-[11px] font-semibold text-emerald-900 dark:text-emerald-300">
                                English Translation{r.detectedLanguage ? ` (from ${r.detectedLanguage})` : ''}
                              </p>
                              <pre className="mt-1.5 whitespace-pre-wrap font-sans text-xs leading-relaxed text-slate-700 dark:text-slate-300">
                                {primaryBody}
                              </pre>
                            </div>
                          ) : (
                            <p className="mt-2 whitespace-pre-wrap text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                              {primaryBody.slice(0, 1200)}
                            </p>
                          )}

                          {hasTranslation && showOrig && (
                            <div className="mt-2 rounded-md border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-300">
                              <p className="text-[11px] font-semibold text-slate-800 dark:text-slate-200">
                                Original Message{r.detectedLanguage ? ` (${r.detectedLanguage})` : ''}
                              </p>
                              <p className="mt-1 font-medium text-slate-800 dark:text-slate-200">
                                Subject: {r.subject}
                              </p>
                              <pre className="mt-1.5 whitespace-pre-wrap font-sans text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                                {r.bodyText}
                              </pre>
                            </div>
                          )}
                        </>
                      );
                    })()}
                    {(r.extractedPrice || r.extractedTerms) && (
                      <div className="mt-3 flex flex-wrap gap-4 border-t border-slate-100 pt-3 text-xs text-slate-700 dark:border-slate-800 dark:text-slate-300">
                        {r.extractedPrice && (
                          <span>
                            Quoted Price:{' '}
                            <strong className="font-mono-tabular text-emerald-700 dark:text-emerald-400">
                              {r.extractedPrice}
                            </strong>
                          </span>
                        )}
                        {r.extractedTerms && (
                          <span>
                            Terms Offered: <strong>{r.extractedTerms}</strong>
                          </span>
                        )}
                      </div>
                    )}

                    {suggestedDraft ? (
                      renderSuggestedDraftBox(suggestedDraft)
                    ) : (
                      <div className="mt-3 rounded-md border border-slate-100 bg-slate-50 px-3.5 py-2 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-800/50 dark:text-slate-400">
                        {r.classification === 'Declined' || matchedSite?.optedOut
                          ? 'No response suggested — publisher declined or opted out.'
                          : r.classification === 'Bounced'
                            ? 'No response suggested — delivery bounced. Try an alternate contact email.'
                            : 'Deal already finalized for this website.'}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {subTab === 'negotiation' && (
        <div className="space-y-4">
          <div className="flex flex-col gap-3 rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Price Negotiation &amp; Manual Approval Workflow (Stage 1: {stage1Pct}% · Stage 2: {stage2Pct}% · Stage 3: Best Rate · Deal Confirmation)
                </h3>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  All offers reply strictly inside the original Gmail thread (preserving subject &amp; headers). When Stage 1 falls below ${settings.stage1MinPrice ?? 10}, Stage 1 defaults to ${settings.stage1MinPrice ?? 10} and Stage 2 adds ${settings.stage2Increment ?? 5}. Gemini analyzes replies and prepares drafts automatically, but never sends any email without your click.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={stage1PendingCount === 0}
                  onClick={onRunAutoStage1All}
                  className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-3 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
                >
                  <FilePlus2 className="h-3.5 w-3.5" />
                  Prepare Pending Stage 1 Drafts ({stage1PendingCount})
                </button>
                <button
                  type="button"
                  disabled={stage2PendingCount === 0}
                  onClick={onRunAutoStage2All}
                  className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap dark:bg-slate-700 dark:hover:bg-slate-600"
                >
                  <FilePlus2 className="h-3.5 w-3.5" />
                  Prepare Pending Stage 2 Drafts ({stage2PendingCount})
                </button>
                <button
                  type="button"
                  disabled={stage3PendingCount === 0}
                  onClick={onRunAutoStage3All}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                >
                  <FilePlus2 className="h-3.5 w-3.5" />
                  Prepare Pending Stage 3 Drafts ({stage3PendingCount})
                </button>
                {onRunAutoDealConfirmationAll && dealConfirmPendingCount > 0 && (
                  <button
                    type="button"
                    onClick={onRunAutoDealConfirmationAll}
                    className="inline-flex items-center gap-1.5 rounded-md bg-emerald-700 px-3 py-2 text-xs font-medium text-white hover:bg-emerald-800 whitespace-nowrap"
                  >
                    <FilePlus2 className="h-3.5 w-3.5" />
                    Prepare Deal Confirmation Drafts ({dealConfirmPendingCount})
                  </button>
                )}
              </div>
            </div>

            <div className="flex items-start gap-2 rounded-md border border-blue-200 bg-blue-50/70 px-3.5 py-2.5 text-xs text-blue-950 dark:border-blue-800/80 dark:bg-blue-950/40 dark:text-blue-200">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-blue-700 dark:text-blue-400" />
              <span>
                <strong>Manual Approval Required:</strong> Every prepared negotiation or Deal Confirmation email stays pending until you review it and explicitly click <strong>Send Now</strong> on that single email.
              </span>
            </div>
          </div>

          <div className="overflow-hidden rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
            {negotiationQueue.length === 0 ? (
              <div className="px-6 py-12 text-center text-xs text-slate-500 dark:text-slate-400">
                No price quotes extracted yet. Sites with quoted prices appear here with automatically calculated {stage1Pct}% (Stage 1), {stage2Pct}% (Stage 2), Stage 3 Best Rate, and Deal Confirmation controls.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-800 dark:bg-slate-800/70 dark:text-slate-300">
                      <th className="px-3 py-3 font-medium">Domain</th>
                      <th className="px-3 py-3 font-medium text-right">Original Quote</th>
                      <th className="px-3 py-3 font-medium text-right">Stage 1 ({stage1Pct}%)</th>
                      <th className="px-3 py-3 font-medium text-right">Stage 2 ({stage2Pct}%)</th>
                      <th className="px-3 py-3 font-medium text-right">Stage 3 / Counter</th>
                      <th className="px-3 py-3 font-medium">Negotiation Stage</th>
                      <th className="px-3 py-3 font-medium">Publisher Response</th>
                      <th className="px-3 py-3 font-medium">Deal Price &amp; Terms</th>
                      <th className="px-3 py-3 font-medium text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {negotiationQueue.map(({ site }) => {
                      const stage1 = calculateStage1Offer(site.quotedPrice, settings);
                      const stage2 = calculateStage2Offer(site.quotedPrice, settings);
                      const stage1Display =
                        site.negotiationOffer ||
                        (stage1.valid ? stage1.formattedOffer : '—');
                      const stage2Display =
                        site.negotiationStage2Offer ||
                        (stage2.valid ? stage2.formattedOffer : '—');
                      const stage = site.negotiationStage || 'None';
                      const counterOrStage3 =
                        site.negotiationStage3Rate || site.publisherCounteroffer || '';

                      const stage3Eval = counterOrStage3
                        ? evaluateStage3Offer(
                            site.quotedPrice,
                            counterOrStage3,
                            maxNegotiationBudgetPercent
                          )
                        : null;

                      const validEmail = isValidOutreachEmail(site.contactEmail).valid;
                      const hasThread = Boolean(site.gmailThreadId || site.replyThreadId);

                      const canSendStage1 =
                        !site.optedOut &&
                        stage1.valid &&
                        validEmail &&
                        hasThread &&
                        (stage === 'None' ||
                          stage === 'Stage 1 — Initial Offer Queued');

                      const canSendStage2 =
                        !site.optedOut &&
                        !site.negotiationStage2SentAtPKT &&
                        site.negotiationOutcome !== 'Accepted' &&
                        !site.finalPrice &&
                        stage2.valid &&
                        validEmail &&
                        hasThread &&
                        (stage === 'Awaiting Publisher Response' ||
                          stage === 'Counteroffer Received' ||
                          stage === 'Stage 1 — Response Received' ||
                          stage === 'Stage 2 — Second Offer Queued');

                      const canSendStage3 =
                        !site.optedOut &&
                        !site.negotiationStage3SentAtPKT &&
                        site.negotiationOutcome !== 'Accepted' &&
                        !site.finalPrice &&
                        validEmail &&
                        hasThread &&
                        stage !== 'Accepted' &&
                        stage !== 'Deal Confirmed' &&
                        stage !== 'Awaiting Final Approval' &&
                        stage !== 'Deal Confirmation Queued' &&
                        stage !== 'Negotiation Rejected' &&
                        (stage === 'Open for Stage 3' ||
                          stage === 'Stage 3 — Best Rate Queued' ||
                          (Boolean(site.negotiationStage2SentAtPKT) &&
                            (stage === 'Awaiting Publisher Response' ||
                              stage === 'Counteroffer Received')));

                      const canConfirmDeal =
                        !site.optedOut &&
                        !site.dealConfirmedAtPKT &&
                        validEmail &&
                        hasThread &&
                        stage !== 'Deal Confirmed' &&
                        stage !== 'Negotiation Rejected' &&
                        (stage === 'Awaiting Final Approval' ||
                          stage === 'Accepted' ||
                          stage === 'Deal Confirmation Queued' ||
                          site.negotiationOutcome === 'Accepted' ||
                          stage === 'Counteroffer Received' ||
                          stage === 'Manual Review Required' ||
                          Boolean(counterOrStage3));

                      const isWaitingStage1 =
                        stage.startsWith('Stage 1 — Offer Sent') ||
                        stage.startsWith('Stage 1 — Initial Offer Sent');
                      const isWaitingStage2 =
                        stage.startsWith('Stage 2 — Offer Sent') ||
                        stage.startsWith('Stage 2 — Second Offer Sent');
                      const isWaitingStage3 =
                        stage === 'Stage 3 — Best Rate Requested';

                      const proposedDealPrice = getProposedDealPrice(site);
                      const dealStatusLabel = computeDealStatus(site);
                      const historyCount = site.emailHistory?.length || 0;

                      const activeNegotiationStageNum: 1 | 2 | 3 | 4 | null =
                        canSendStage1
                          ? 1
                          : canSendStage2
                            ? 2
                            : canSendStage3
                              ? 3
                              : canConfirmDeal
                                ? 4
                                : null;
                      const activeNegDraft = activeNegotiationStageNum
                        ? resolveNegotiationSuggestedDraft(
                            site,
                            activeNegotiationStageNum,
                            proposedDealPrice
                          )
                        : null;
                      const isEditingNegDraft =
                        Boolean(activeNegDraft) && editingDraftId === activeNegDraft?.id;

                      return (
                        <React.Fragment key={site.id}>
                          <tr className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                            <td className="px-3 py-3">
                              <p className="font-medium text-slate-900 dark:text-slate-100">{site.domainName}</p>
                              <p className="font-mono-tabular text-[11px] text-slate-500 dark:text-slate-400">
                                {site.contactEmail}
                              </p>
                              {site.originalEmailSubject && (
                                <p
                                  className="mt-0.5 max-w-[200px] truncate text-[10px] text-slate-500 dark:text-slate-400"
                                  title={`Subject: ${site.originalEmailSubject}`}
                                >
                                  {site.originalEmailSubject}
                                </p>
                              )}
                              {!hasThread && (
                                <p className="mt-0.5 text-[10px] font-medium text-rose-700 dark:text-rose-400">
                                  Missing Gmail thread
                                </p>
                              )}
                              <button
                                type="button"
                                onClick={() => setHistorySiteId(site.id)}
                                className="mt-1 inline-flex items-center gap-1 rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
                              >
                                <History className="h-3 w-3" />
                                Full History ({historyCount})
                              </button>
                            </td>
                            <td className="px-3 py-3 text-right font-mono-tabular font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                              <span className="inline-flex items-center gap-0.5">
                                <DollarSign className="h-3 w-3 text-slate-400 dark:text-slate-500" />
                                {site.quotedPrice || '—'}
                              </span>
                            </td>
                            <td className="px-3 py-3 text-right font-mono-tabular font-semibold text-blue-700 dark:text-blue-400 whitespace-nowrap">
                              {stage1Display}
                            </td>
                            <td className="px-3 py-3 text-right font-mono-tabular font-semibold text-slate-800 dark:text-slate-200 whitespace-nowrap">
                              {stage2Display}
                            </td>
                            <td className="px-3 py-3 text-right whitespace-nowrap">
                              <span className="font-mono-tabular font-semibold text-amber-700 dark:text-amber-400">
                                {counterOrStage3 || '—'}
                              </span>
                              {stage3Eval && stage3Eval.valid && stage3Eval.percentOfOriginal !== null && (
                                <p
                                  className={`mt-0.5 text-[10px] font-medium ${
                                    stage3Eval.isReasonable
                                      ? 'text-emerald-700 dark:text-emerald-400'
                                      : 'text-rose-700 dark:text-rose-400'
                                  }`}
                                  title={stage3Eval.summary}
                                >
                                  {stage3Eval.percentOfOriginal}% of quote ({stage3Eval.isReasonable ? 'Within budget' : 'Over budget'})
                                </p>
                              )}
                            </td>
                            <td className="px-3 py-3 whitespace-nowrap">
                              <span
                                className={`inline-block rounded px-2 py-0.5 text-[11px] font-medium ${getStageBadgeClass(stage)}`}
                              >
                                {dealStatusLabel}
                              </span>
                              {stage !== 'None' && stage !== dealStatusLabel && (
                                <p className="mt-0.5 text-[10px] text-slate-500 dark:text-slate-400">
                                  {stage}
                                </p>
                              )}
                              {activeNegDraft && activeNegDraft.approvalStatus === 'Approved' && (
                                <p className="mt-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-400">
                                  {activeNegDraft.queuedForAutoSend
                                    ? `Approved · Queued${activeNegDraft.scheduledForPKT ? ` (${activeNegDraft.scheduledForPKT})` : ''}`
                                    : 'Response Approved'}
                                </p>
                              )}
                              {site.spreadsheetSyncError && (
                                <p
                                  className="mt-1 flex max-w-[180px] items-center gap-1 whitespace-normal text-[10px] font-medium text-rose-700 dark:text-rose-400"
                                  title={site.spreadsheetSyncError}
                                >
                                  <AlertTriangle className="h-3 w-3 shrink-0" />
                                  {site.spreadsheetSyncError}
                                </p>
                              )}
                            </td>
                            <td className="max-w-xs px-3 py-3 text-slate-700 dark:text-slate-300">
                              {site.negotiationResponse ? (
                                <span title={site.negotiationResponse}>
                                  {site.negotiationResponse}
                                </span>
                              ) : (
                                site.termsOffered || '—'
                              )}
                            </td>
                            <td className="px-3 py-3 whitespace-nowrap">
                              {stage === 'Deal Confirmed' ? (
                                <div>
                                  <p className="font-mono-tabular font-semibold text-emerald-700 dark:text-emerald-400">
                                    {site.finalPrice || 'Confirmed'}
                                  </p>
                                  <p className="text-[10px] text-slate-500 dark:text-slate-400">
                                    {site.backlinkTerms || 'Do-follow backlink'} · {site.paymentMethod || 'PayPal or Payoneer'}
                                  </p>
                                  {site.dealConfirmedAtPKT && (
                                    <p className="font-mono-tabular text-[10px] text-slate-400 dark:text-slate-500">
                                      {site.dealConfirmedAtPKT}
                                    </p>
                                  )}
                                </div>
                              ) : canConfirmDeal ? (
                                <div className="flex items-center gap-1">
                                  <input
                                    type="text"
                                    value={proposedDealPrice}
                                    onChange={(e) =>
                                      setDealPriceInputs((prev) => ({
                                        ...prev,
                                        [site.id]: e.target.value,
                                      }))
                                    }
                                    placeholder="Agreed price"
                                    aria-label={`Agreed deal price for ${site.domainName}`}
                                    className="w-20 rounded border border-slate-200 bg-white px-2 py-1 font-mono-tabular text-[11px] text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-blue-500"
                                  />
                                </div>
                              ) : (
                                <span className="font-mono-tabular font-medium text-slate-600 dark:text-slate-400">
                                  {site.finalPrice || '—'}
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-3 text-right whitespace-nowrap">
                              <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                                {activeNegDraft ? (
                                  activeNegDraft.approvalStatus === 'Skipped' ? (
                                    <>
                                      <span className="rounded bg-slate-100 px-2 py-1 text-[11px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-400">
                                        Skipped
                                      </span>
                                      <button
                                        type="button"
                                        onClick={() => onRestoreInboxDraft(activeNegDraft.id)}
                                        className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                                      >
                                        <RotateCcw className="h-3 w-3" />
                                        Restore
                                      </button>
                                      {canConfirmDeal && (
                                        <button
                                          type="button"
                                          onClick={() => onMarkNegotiationRejected(site)}
                                          className="inline-flex items-center gap-1 rounded border border-rose-200 bg-white px-2 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-50 dark:border-rose-800/80 dark:bg-slate-800 dark:text-rose-400 dark:hover:bg-rose-950/50"
                                        >
                                          <XCircle className="h-3 w-3" />
                                          Reject
                                        </button>
                                      )}
                                    </>
                                  ) : (
                                    <>
                                      {onGenerateAiDraftSingle && (
                                        <button
                                          type="button"
                                          disabled={generatingAiDraftId === activeNegDraft.id}
                                          onClick={() => onGenerateAiDraftSingle(activeNegDraft)}
                                          title="Generate or refine with Gemini AI"
                                          className="inline-flex items-center gap-1 rounded border border-blue-200 bg-blue-50 px-2 py-1 text-[11px] font-medium text-blue-800 hover:bg-blue-100 disabled:opacity-50 dark:border-blue-800/80 dark:bg-blue-950/60 dark:text-blue-300 dark:hover:bg-blue-950"
                                        >
                                          {generatingAiDraftId === activeNegDraft.id ? (
                                            <Loader2 className="h-3 w-3 animate-spin" />
                                          ) : (
                                            <Sparkles className="h-3 w-3" />
                                          )}
                                          {generatingAiDraftId === activeNegDraft.id
                                            ? 'Generating...'
                                            : 'Gemini'}
                                        </button>
                                      )}

                                      <button
                                        type="button"
                                        onClick={() =>
                                          setEditingDraftId(
                                            isEditingNegDraft ? null : activeNegDraft.id
                                          )
                                        }
                                        className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                                      >
                                        <Edit3 className="h-3 w-3" />
                                        {isEditingNegDraft ? 'Done Editing' : 'Edit Mail'}
                                      </button>

                                      {(activeNegDraft.approvalStatus === 'Pending Approval' ||
                                        activeNegDraft.approvalStatus === 'Draft') && (
                                        <button
                                          type="button"
                                          onClick={() => onApproveInboxDraft(activeNegDraft)}
                                          className="inline-flex items-center gap-1 rounded border border-emerald-700 bg-emerald-50 px-2 py-1 text-[11px] font-medium text-emerald-800 hover:bg-emerald-100 dark:bg-emerald-950/60 dark:text-emerald-300 dark:hover:bg-emerald-950"
                                        >
                                          <Check className="h-3 w-3" />
                                          Approve
                                        </button>
                                      )}

                                      <button
                                        type="button"
                                        disabled={
                                          Boolean(sendingDraftId) ||
                                          (activeNegotiationStageNum === 4 && !proposedDealPrice.trim())
                                        }
                                        onClick={() =>
                                          !connectedEmail || !hasGmailToken
                                            ? onRequireSignIn()
                                            : onSendInboxDraftNow(activeNegDraft)
                                        }
                                        className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-[11px] font-medium text-white disabled:opacity-50 ${
                                          activeNegotiationStageNum === 4
                                            ? 'bg-emerald-700 hover:bg-emerald-800'
                                            : 'bg-blue-700 hover:bg-blue-800'
                                        }`}
                                      >
                                        <Send className="h-3 w-3" />
                                        Send Now
                                      </button>

                                      <button
                                        type="button"
                                        onClick={() => {
                                          if (isEditingNegDraft) setEditingDraftId(null);
                                          onSkipInboxDraft(activeNegDraft);
                                        }}
                                        className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
                                      >
                                        <SkipForward className="h-3 w-3" />
                                        Skip
                                      </button>

                                      {canConfirmDeal && (
                                        <button
                                          type="button"
                                          onClick={() => onMarkNegotiationRejected(site)}
                                          className="inline-flex items-center gap-1 rounded border border-rose-200 bg-white px-2 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-50 dark:border-rose-800/80 dark:bg-slate-800 dark:text-rose-400 dark:hover:bg-rose-950/50"
                                        >
                                          <XCircle className="h-3 w-3" />
                                          Reject
                                        </button>
                                      )}
                                    </>
                                  )
                                ) : (
                                  <>
                                    {isWaitingStage1 ? (
                                      <span className="text-[11px] font-medium text-blue-700 dark:text-blue-400">
                                        Waiting for Stage 1 reply
                                      </span>
                                    ) : isWaitingStage2 ? (
                                      <span className="text-[11px] font-medium text-blue-700 dark:text-blue-400">
                                        Waiting for Stage 2 reply
                                      </span>
                                    ) : isWaitingStage3 ? (
                                      <span className="text-[11px] font-medium text-blue-700 dark:text-blue-400">
                                        Waiting for Stage 3 rate
                                      </span>
                                    ) : stage === 'Deal Confirmed' ? (
                                      <div className="flex flex-col items-end gap-1">
                                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                                          <CheckCircle2 className="h-3.5 w-3.5" />
                                          Deal Confirmed ({site.finalPrice})
                                        </span>
                                        <button
                                          type="button"
                                          disabled={archivingSiteId === site.id}
                                          onClick={async () => {
                                            setArchivingSiteId(site.id);
                                            try {
                                              await onArchiveVerifiedDeal(site);
                                            } finally {
                                              setArchivingSiteId(null);
                                            }
                                          }}
                                          className="inline-flex items-center gap-1 rounded bg-emerald-700 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-800 disabled:opacity-50"
                                        >
                                          <Archive className="h-3 w-3" />
                                          {archivingSiteId === site.id
                                            ? 'Verifying...'
                                            : hasConnectedSheet
                                              ? 'Verify & Archive to Sheet'
                                              : 'Connect Sheet & Archive'}
                                        </button>
                                      </div>
                                    ) : stage === 'Negotiation Rejected' ? (
                                      <span className="text-[11px] font-medium text-rose-700 dark:text-rose-400">
                                        Negotiation Rejected
                                      </span>
                                    ) : canConfirmDeal && !proposedDealPrice.trim() ? (
                                      <span className="text-[11px] text-slate-500 dark:text-slate-400">
                                        Enter Deal Price
                                      </span>
                                    ) : (
                                      <span className="text-[11px] font-medium text-slate-600 dark:text-slate-400">
                                        {stage}
                                      </span>
                                    )}
                                  </>
                                )}
                              </div>
                            </td>
                          </tr>
                          {isEditingNegDraft && activeNegDraft && (
                            <tr className="bg-slate-50/80 dark:bg-slate-800/40">
                              <td colSpan={9} className="px-4 pb-4 pt-1">
                                {renderSuggestedDraftBox(activeNegDraft)}
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {subTab === 'followups' && (
        <div className="rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          {followUpCandidates.length === 0 ? (
            <div className="px-6 py-12 text-center text-xs text-slate-500 dark:text-slate-400">
              No sent threads awaiting follow-up. Follow-ups are suggested at 5 days and 10 days (max 2) in Asia/Karachi time.
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {followUpCandidates.map(
                ({ site, elapsedDays, targetFollowUp, due, requiredDays }) => {
                  const fuDraft = resolveFollowUpSuggestedDraft(site, targetFollowUp);
                  return (
                    <div key={site.id} className="p-6">
                      <div className="flex flex-wrap items-center justify-between gap-4">
                        <div>
                          <div className="flex items-center gap-2 text-sm">
                            <span className="font-semibold text-slate-900 dark:text-slate-100">
                              {site.domainName}
                            </span>
                            <span className="text-slate-400 dark:text-slate-500">·</span>
                            <span className="font-mono-tabular text-xs text-slate-600 dark:text-slate-400">
                              {site.contactEmail}
                            </span>
                            {due && (
                              <span className="rounded bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                                Follow-Up #{targetFollowUp} Due
                              </span>
                            )}
                          </div>
                          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                            Sent {site.emailSentDate} ·{' '}
                            <span className="font-mono-tabular">{elapsedDays}</span> day(s) elapsed ·
                            Follow-up #{targetFollowUp} (threshold {requiredDays} days)
                          </p>
                        </div>
                      </div>
                      {renderSuggestedDraftBox(fuDraft)}
                    </div>
                  );
                }
              )}
            </div>
          )}
        </div>
      )}

      {/* Complete Email & Negotiation History Modal */}
      {historySite && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 dark:bg-slate-950/80"
          role="dialog"
          aria-modal="true"
        >
          <div className="flex max-h-[90vh] w-full max-w-3xl flex-col rounded-lg border border-slate-200 bg-white shadow-xl dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-6 py-4 dark:border-slate-800">
              <div>
                <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Complete Email &amp; Negotiation History — {historySite.domainName}
                </h3>
                <p className="mt-0.5 font-mono-tabular text-xs text-slate-500 dark:text-slate-400">
                  {historySite.contactEmail} · Thread ID: {historySite.gmailThreadId || historySite.replyThreadId || 'N/A'}
                  {historySite.replyThreadId &&
                  historySite.gmailThreadId &&
                  historySite.replyThreadId !== historySite.gmailThreadId
                    ? ` · Reply Thread: ${historySite.replyThreadId}`
                    : ''}
                  {historySite.originalEmailSubject
                    ? ` · Subject: ${historySite.originalEmailSubject}`
                    : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setHistorySiteId(null)}
                className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:text-slate-500 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                aria-label="Close history modal"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 border-b border-slate-100 bg-slate-50 px-6 py-3 text-xs sm:grid-cols-6 dark:border-slate-800 dark:bg-slate-800/60">
              <div>
                <p className="text-[10px] uppercase text-slate-500 dark:text-slate-400">Deal Status</p>
                <p className="font-semibold text-slate-900 dark:text-slate-100">
                  {computeDealStatus(historySite)}
                </p>
              </div>
              <div>
                <p className="text-[10px] uppercase text-slate-500 dark:text-slate-400">Original Quote</p>
                <p className="font-mono-tabular font-semibold text-slate-900 dark:text-slate-100">
                  {historySite.quotedPrice || '—'}
                </p>
              </div>
              <div>
                <p className="text-[10px] uppercase text-slate-500 dark:text-slate-400">Stage 1 ({stage1Pct}%)</p>
                <p className="font-mono-tabular font-semibold text-blue-700 dark:text-blue-400">
                  {historySite.negotiationOffer || '—'}
                </p>
              </div>
              <div>
                <p className="text-[10px] uppercase text-slate-500 dark:text-slate-400">Stage 2 ({stage2Pct}%)</p>
                <p className="font-mono-tabular font-semibold text-slate-800 dark:text-slate-200">
                  {historySite.negotiationStage2Offer || '—'}
                </p>
              </div>
              <div>
                <p className="text-[10px] uppercase text-slate-500 dark:text-slate-400">Counteroffer(s)</p>
                <p className="font-mono-tabular font-semibold text-amber-700 dark:text-amber-400">
                  {historySite.publisherCounteroffersHistory?.length
                    ? historySite.publisherCounteroffersHistory.join(', ')
                    : historySite.negotiationStage3Rate ||
                      historySite.publisherCounteroffer ||
                      '—'}
                </p>
              </div>
              <div>
                <p className="text-[10px] uppercase text-slate-500 dark:text-slate-400">Agreed Price</p>
                <p className="font-mono-tabular font-semibold text-emerald-700 dark:text-emerald-400">
                  {historySite.finalPrice || '—'}
                </p>
              </div>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto px-6 py-5">
              {historySite.emailHistory && historySite.emailHistory.length > 0 ? (
                historySite.emailHistory.map((entry, idx) => {
                  const entryKey = entry.id || `${idx}-${entry.timestampPKT}`;
                  const hasEntryTranslation = Boolean(
                    entry.translatedBody && entry.translatedBody.trim()
                  );
                  const showEntryOrig = Boolean(expandedOriginalHistoryIds[entryKey]);
                  const displaySubject = hasEntryTranslation
                    ? entry.translatedSubject || entry.subject
                    : entry.subject;
                  const displayBody = hasEntryTranslation
                    ? entry.translatedBody!
                    : entry.body;

                  return (
                    <div
                      key={entryKey}
                      className={`rounded-lg border p-4 text-xs ${
                        entry.direction === 'Outgoing'
                          ? 'border-blue-200 bg-blue-50/40 dark:border-blue-800/70 dark:bg-blue-950/30'
                          : 'border-emerald-200 bg-emerald-50/40 dark:border-emerald-800/70 dark:bg-emerald-950/30'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/70 pb-2 dark:border-slate-700/70">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`rounded px-2 py-0.5 text-[10px] font-semibold ${
                              entry.direction === 'Outgoing'
                                ? 'bg-blue-700 text-white'
                                : 'bg-emerald-700 text-white'
                            }`}
                          >
                            {entry.direction} · {entry.stageLabel}
                          </span>
                          <span className="font-mono-tabular text-[11px] text-slate-600 dark:text-slate-400">
                            {entry.fromEmail} → {entry.toEmail}
                          </span>
                          {hasEntryTranslation && (
                            <span className="rounded bg-white/80 px-2 py-0.5 text-[10px] font-medium text-emerald-800 dark:bg-emerald-950/80 dark:text-emerald-300">
                              English Translation
                              {entry.detectedLanguage ? ` (from ${entry.detectedLanguage})` : ''}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          {hasEntryTranslation && (
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedOriginalHistoryIds((prev) => ({
                                  ...prev,
                                  [entryKey]: !prev[entryKey],
                                }))
                              }
                              className="rounded border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                            >
                              {showEntryOrig ? 'Hide Original' : 'View Original'}
                            </button>
                          )}
                          <span className="font-mono-tabular text-[11px] text-slate-500 dark:text-slate-400">
                            {entry.timestampPKT}
                          </span>
                        </div>
                      </div>
                      <p className="mt-2 font-medium text-slate-900 dark:text-slate-100">
                        Subject: {displaySubject}
                      </p>
                      <pre className="mt-2 whitespace-pre-wrap font-sans text-xs leading-relaxed text-slate-700 dark:text-slate-300">
                        {displayBody}
                      </pre>
                      {hasEntryTranslation && showEntryOrig && (
                        <div className="mt-3 rounded border border-slate-200 bg-white p-3 dark:border-slate-700 dark:bg-slate-900">
                          <p className="text-[11px] font-semibold text-slate-700 dark:text-slate-200">
                            Original Message
                            {entry.detectedLanguage ? ` (${entry.detectedLanguage})` : ''}
                          </p>
                          <p className="mt-1 font-medium text-slate-800 dark:text-slate-200">
                            Subject: {entry.subject}
                          </p>
                          <pre className="mt-1 whitespace-pre-wrap font-sans text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                            {entry.body}
                          </pre>
                        </div>
                      )}
                    </div>
                  );
                })
              ) : (
                <div className="space-y-3 text-xs">
                  {historySite.initialEmailBody && (
                    <div className="rounded-lg border border-blue-200 bg-blue-50/40 p-4 dark:border-blue-800/70 dark:bg-blue-950/30">
                      <p className="font-semibold text-blue-900 dark:text-blue-300">Initial Email Sent</p>
                      <pre className="mt-2 whitespace-pre-wrap font-sans text-slate-700 dark:text-slate-300">
                        {historySite.initialEmailBody}
                      </pre>
                    </div>
                  )}
                  {historySite.stage1EmailBody && (
                    <div className="rounded-lg border border-blue-200 bg-blue-50/40 p-4 dark:border-blue-800/70 dark:bg-blue-950/30">
                      <p className="font-semibold text-blue-900 dark:text-blue-300">
                        Stage 1 Negotiation Email ({stage1Pct}%)
                      </p>
                      <pre className="mt-2 whitespace-pre-wrap font-sans text-slate-700 dark:text-slate-300">
                        {historySite.stage1EmailBody}
                      </pre>
                    </div>
                  )}
                  {historySite.stage2EmailBody && (
                    <div className="rounded-lg border border-blue-200 bg-blue-50/40 p-4 dark:border-blue-800/70 dark:bg-blue-950/30">
                      <p className="font-semibold text-blue-900 dark:text-blue-300">
                        Stage 2 Negotiation Email ({stage2Pct}%)
                      </p>
                      <pre className="mt-2 whitespace-pre-wrap font-sans text-slate-700 dark:text-slate-300">
                        {historySite.stage2EmailBody}
                      </pre>
                    </div>
                  )}
                  {historySite.stage3EmailBody && (
                    <div className="rounded-lg border border-blue-200 bg-blue-50/40 p-4 dark:border-blue-800/70 dark:bg-blue-950/30">
                      <p className="font-semibold text-blue-900 dark:text-blue-300">
                        Stage 3 Negotiation Email (Best Discounted Rate)
                      </p>
                      <pre className="mt-2 whitespace-pre-wrap font-sans text-slate-700 dark:text-slate-300">
                        {historySite.stage3EmailBody}
                      </pre>
                    </div>
                  )}
                  {historySite.publisherResponsesHistory?.map((resp, idx) => (
                    <div
                      key={idx}
                      className="rounded-lg border border-emerald-200 bg-emerald-50/40 p-4 dark:border-emerald-800/70 dark:bg-emerald-950/30"
                    >
                      <p className="font-semibold text-emerald-900 dark:text-emerald-300">
                        Publisher Response #{idx + 1}
                      </p>
                      <pre className="mt-2 whitespace-pre-wrap font-sans text-slate-700 dark:text-slate-300">
                        {resp}
                      </pre>
                    </div>
                  ))}
                  {historySite.dealConfirmationEmailBody && (
                    <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 p-4 dark:border-emerald-800/70 dark:bg-emerald-950/40">
                      <p className="font-semibold text-emerald-900 dark:text-emerald-300">
                        Deal Confirmation Email ({historySite.dealConfirmationSentAtPKT || historySite.dealConfirmedAtPKT})
                      </p>
                      <pre className="mt-2 whitespace-pre-wrap font-sans text-slate-700 dark:text-slate-300">
                        {historySite.dealConfirmationEmailBody}
                      </pre>
                    </div>
                  )}
                  {!historySite.initialEmailBody &&
                    !historySite.stage1EmailBody &&
                    !historySite.publisherResponsesHistory?.length && (
                      <p className="py-8 text-center text-slate-500 dark:text-slate-400">
                        No full email bodies captured yet. Click &ldquo;Sync Gmail Replies&rdquo; to backfill this thread&apos;s complete history from Gmail.
                      </p>
                    )}
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-200 px-6 py-3 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setHistorySiteId(null)}
                className="rounded-md border border-slate-200 px-4 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
