import React, { useState } from 'react';
import {
  AlertCircle,
  Check,
  Clock,
  Edit3,
  FileText,
  Loader2,
  Mail,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  SkipForward,
  Sparkles,
  XCircle,
} from 'lucide-react';
import { getRecipientBusinessHoursInfo } from '../shared/timezone.ts';
import {
  DEFAULT_SETTINGS,
  formatCountdownSeconds,
} from '../services/outreachUtils.ts';
import type {
  OutreachDraft,
  OutreachSettings,
  WebsiteRow,
} from '../shared/types.ts';

interface EmailOutreachViewProps {
  sites: WebsiteRow[];
  drafts: OutreachDraft[];
  settings: OutreachSettings;
  templateRevision?: number;
  connectedEmail: string | null;
  hasGmailToken: boolean;
  draftLoadStatus: string;
  sentToday: number;
  sendingDraftId: string | null;
  autoQueuePaused?: boolean;
  queueNowMs?: number;
  generatingAiDraftId?: string | null;
  isGeneratingAiBatch?: boolean;
  onLoadGmailDraft: () => void;
  onUpdateSettings: (patch: Partial<OutreachSettings>) => void;
  onGenerateDrafts: () => void;
  onRegenerateDrafts: () => void;
  onGenerateAiDrafts?: () => void;
  onGenerateAiDraftSingle?: (draft: OutreachDraft) => Promise<void> | void;
  onUpdateDraft: (draftId: string, patch: Partial<OutreachDraft>) => void;
  onApproveDraft: (draftId: string) => void;
  onUnapproveDraft?: (draftId: string) => void;
  onToggleAutoQueuePaused?: () => void;
  onSkipDraft: (draftId: string) => void;
  onRetryDraft: (draftId: string) => void;
  onSendApprovedSingle: (draft: OutreachDraft) => void;
  onRequireSignIn: () => void;
}

export const EmailOutreachView: React.FC<EmailOutreachViewProps> = ({
  sites,
  drafts,
  settings,
  templateRevision = 0,
  connectedEmail,
  hasGmailToken,
  draftLoadStatus,
  sentToday,
  sendingDraftId,
  autoQueuePaused = false,
  queueNowMs = Date.now(),
  generatingAiDraftId = null,
  isGeneratingAiBatch = false,
  onLoadGmailDraft,
  onUpdateSettings,
  onGenerateDrafts,
  onRegenerateDrafts,
  onGenerateAiDrafts,
  onGenerateAiDraftSingle,
  onUpdateDraft,
  onApproveDraft,
  onUnapproveDraft,
  onToggleAutoQueuePaused,
  onSkipDraft,
  onRetryDraft,
  onSendApprovedSingle,
  onRequireSignIn,
}) => {
  const [editingDraftId, setEditingDraftId] = useState<string | null>(null);
  const [showTemplates, setShowTemplates] = useState(false);

  const pendingOrApprovedDrafts = drafts.filter(
    (d) =>
      d.approvalStatus === 'Draft' ||
      d.approvalStatus === 'Pending Approval' ||
      d.approvalStatus === 'Approved'
  );
  const queuedApprovedDrafts = drafts
    .filter((d) => d.approvalStatus === 'Approved' && d.queuedForAutoSend)
    .sort((a, b) => (a.scheduledSendAtMs ?? 0) - (b.scheduledSendAtMs ?? 0));
  const nextQueuedDraft = queuedApprovedDrafts[0];
  const activeSendingDraft = sendingDraftId
    ? drafts.find((d) => d.id === sendingDraftId)
    : undefined;
  const approvedCount = drafts.filter((d) => d.approvalStatus === 'Approved').length;
  const sentOrProcessedDrafts = drafts.filter(
    (d) =>
      d.approvalStatus === 'Sent' ||
      d.approvalStatus === 'Failed' ||
      d.approvalStatus === 'Skipped'
  );

  return (
    <div className="space-y-6">
      {/* Sender & Draft Controls */}
      <div className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Email Composer & Approval Queue
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Sender:{' '}
              <span className="font-medium text-slate-800 dark:text-slate-200">
                {settings.senderName}
              </span>{' '}
              ({connectedEmail || 'Gmail not connected'}) · Today (PKT):{' '}
              <span className="font-mono-tabular font-medium text-slate-800 dark:text-slate-200">
                {sentToday}/{settings.dailyEmailLimit}
              </span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!connectedEmail || !hasGmailToken ? (
              <button
                type="button"
                onClick={onRequireSignIn}
                className="rounded-md bg-blue-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap"
              >
                {connectedEmail ? 'Authorize Gmail Session' : 'Connect Gmail to Send'}
              </button>
            ) : (
              <button
                type="button"
                onClick={onLoadGmailDraft}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 whitespace-nowrap"
              >
                <FileText className="h-3.5 w-3.5" />
                Load Gmail Draft
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowTemplates((v) => !v)}
              className="rounded-md border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 whitespace-nowrap"
            >
              {showTemplates ? 'Hide Template' : 'Edit English Template'}
            </button>
            {onGenerateAiDrafts && (
              <button
                type="button"
                onClick={onGenerateAiDrafts}
                disabled={sites.length === 0 || isGeneratingAiBatch}
                className="inline-flex items-center gap-1.5 rounded-md border border-blue-200 bg-blue-50 px-3.5 py-2 text-xs font-medium text-blue-800 hover:bg-blue-100 disabled:opacity-50 dark:border-blue-800/80 dark:bg-blue-950/50 dark:text-blue-300 dark:hover:bg-blue-900/50 whitespace-nowrap"
              >
                {isGeneratingAiBatch ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                {isGeneratingAiBatch ? 'Generating AI Drafts...' : 'Prepare AI Drafts'}
              </button>
            )}
            <button
              type="button"
              onClick={onRegenerateDrafts}
              disabled={pendingOrApprovedDrafts.length === 0 || isGeneratingAiBatch}
              title="Regenerate existing unsent drafts using updated templates and latest settings"
              className="inline-flex items-center gap-1.5 rounded-md border border-blue-200 bg-white px-3.5 py-2 text-xs font-medium text-blue-700 hover:bg-blue-50 disabled:opacity-50 dark:border-blue-800/80 dark:bg-slate-800 dark:text-blue-300 dark:hover:bg-slate-700 whitespace-nowrap"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Again Prepare Outreach Drafts
            </button>
            <button
              type="button"
              onClick={onGenerateDrafts}
              disabled={sites.length === 0 || isGeneratingAiBatch}
              className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
            >
              <Mail className="h-3.5 w-3.5" />
              Prepare Outreach Drafts
            </button>
          </div>
        </div>

        {(!connectedEmail || !hasGmailToken) && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-md border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900 dark:border-amber-800/80 dark:bg-amber-950/50 dark:text-amber-200">
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" />
              <span>
                {!connectedEmail
                  ? 'Sign in with your Google account to send outreach emails via Gmail.'
                  : 'Your Gmail sending session expired or needs re-authorization before emails can be sent.'}
              </span>
            </div>
            <button
              type="button"
              onClick={onRequireSignIn}
              className="rounded border border-amber-300 bg-white px-2.5 py-1 text-xs font-medium text-amber-900 hover:bg-amber-100 dark:border-amber-700 dark:bg-amber-900/60 dark:text-amber-100 dark:hover:bg-amber-900 whitespace-nowrap"
            >
              {connectedEmail ? 'Reconnect Gmail' : 'Sign in with Google'}
            </button>
          </div>
        )}

        {draftLoadStatus && (
          <p className="mt-3 text-xs text-slate-600 dark:text-slate-400">{draftLoadStatus}</p>
        )}

        {settings.outreachPaused && (
          <div className="mt-4 flex items-center gap-2 rounded-md border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-800 dark:border-rose-800/80 dark:bg-rose-950/50 dark:text-rose-200">
            <ShieldAlert className="h-4 w-4 shrink-0 text-rose-700 dark:text-rose-400" />
            <span>
              Sending is paused: {settings.pauseReason || 'Bounce rate exceeded 5%'}.
            </span>
          </div>
        )}
      </div>

      {/* Template Editor Drawer */}
      {showTemplates && (
        <div
          key={`outreach-tpl-${templateRevision}`}
          className="rounded-lg border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3 dark:border-slate-800">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Initial Outreach Email Template (English)
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Placeholders: {'{{greetingName}}'}, {'{{websiteName}}'}, {'{{domain}}'}, {'{{category}}'}, {'{{senderName}}'}, {'{{senderEmail}}'}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  onUpdateSettings({
                    englishSubject: DEFAULT_SETTINGS.englishSubject,
                    englishBody: DEFAULT_SETTINGS.englishBody,
                  })
                }
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                <RotateCcw className="h-3 w-3" />
                Reset Default
              </button>
            </div>
          </div>

          <div className="mt-4 space-y-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">Subject</label>
              <input
                type="text"
                value={settings.englishSubject}
                onChange={(e) => onUpdateSettings({ englishSubject: e.target.value })}
                className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-700 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:border-blue-500"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">Body</label>
              <textarea
                rows={12}
                value={settings.englishBody}
                onChange={(e) => onUpdateSettings({ englishBody: e.target.value })}
                className="mt-1 w-full rounded-md border border-slate-200 bg-white p-3 font-sans text-xs leading-relaxed text-slate-900 focus:border-blue-700 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:border-blue-500"
              />
            </div>
          </div>
        </div>
      )}

      {/* Automatic Sending Queue Status */}
      {(queuedApprovedDrafts.length > 0 || approvedCount > 0 || Boolean(activeSendingDraft)) && (
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-blue-200 bg-blue-50 px-5 py-3.5 dark:border-blue-800/80 dark:bg-blue-950/50">
          <div className="flex items-center gap-3">
            {activeSendingDraft ? (
              <Loader2 className="h-5 w-5 shrink-0 animate-spin text-blue-700 dark:text-blue-400" />
            ) : (
              <Clock className="h-5 w-5 shrink-0 text-blue-700 dark:text-blue-400" />
            )}
            <div>
              <p className="text-sm font-semibold text-blue-950 dark:text-blue-200">
                {queuedApprovedDrafts.length > 0
                  ? `${queuedApprovedDrafts.length} Approved Email(s) in Automatic Sending Queue`
                  : `${approvedCount} Approved Email(s)`}
              </p>
              <p className="text-xs text-blue-800 dark:text-blue-300">
                {activeSendingDraft ? (
                  <>
                    Sending to <span className="font-semibold">{activeSendingDraft.domainName}</span> via Gmail now... Subsequent approved emails will wait a random {settings.minDelayMinutes}–{settings.maxDelayMinutes} minute gap.
                  </>
                ) : !connectedEmail || !hasGmailToken ? (
                  'Authorize Gmail to start sending queued approved emails automatically.'
                ) : settings.outreachPaused ? (
                  `Automatic sending paused: ${settings.pauseReason || 'Bounce rate threshold exceeded'}.`
                ) : autoQueuePaused ? (
                  `Queue is paused. Click Resume Queue to continue automatic delivery with ${settings.minDelayMinutes}–${settings.maxDelayMinutes} minute random gaps.`
                ) : sentToday >= settings.dailyEmailLimit ? (
                  `Daily sending limit (${settings.dailyEmailLimit}/day PKT) reached. Remaining approved emails will stay queued.`
                ) : nextQueuedDraft ? (
                  (() => {
                    const remainingSec = Math.max(
                      0,
                      Math.ceil(
                        ((nextQueuedDraft.scheduledSendAtMs ?? queueNowMs) -
                          queueNowMs) /
                          1000
                      )
                    );
                    return remainingSec > 1 ? (
                      <>
                        Next email (<span className="font-semibold">{nextQueuedDraft.domainName}</span>) sends in{' '}
                        <span className="font-mono-tabular font-semibold">
                          {formatCountdownSeconds(remainingSec)}
                        </span>{' '}
                        {nextQueuedDraft.scheduledForPKT ? `(${nextQueuedDraft.scheduledForPKT})` : ''} · Random gap: {settings.minDelayMinutes}–{settings.maxDelayMinutes} min.
                      </>
                    ) : (
                      <>
                        Dispatching <span className="font-semibold">{nextQueuedDraft.domainName}</span> via Gmail shortly (random gap: {settings.minDelayMinutes}–{settings.maxDelayMinutes} min between consecutive sends).
                      </>
                    );
                  })()
                ) : (
                  'Only emails you explicitly approve are queued for automatic Gmail delivery.'
                )}
              </p>
            </div>
          </div>
          {queuedApprovedDrafts.length > 0 && onToggleAutoQueuePaused && (
            <button
              type="button"
              onClick={onToggleAutoQueuePaused}
              className="inline-flex items-center gap-1.5 rounded-md border border-blue-300 bg-white px-3 py-1.5 text-xs font-medium text-blue-900 hover:bg-blue-100 dark:border-blue-700 dark:bg-slate-900 dark:text-blue-200 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              {autoQueuePaused ? (
                <>
                  <Play className="h-3.5 w-3.5" />
                  Resume Queue
                </>
              ) : (
                <>
                  <Pause className="h-3.5 w-3.5" />
                  Pause Queue
                </>
              )}
            </button>
          )}
        </div>
      )}

      {/* Draft Previews */}
      <div className="space-y-4">
        {pendingOrApprovedDrafts.length === 0 ? (
          <div className="rounded-lg border border-slate-200 bg-white px-6 py-12 text-center dark:border-slate-800 dark:bg-slate-900">
            <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
              No outreach previews in the approval queue
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Research your imported websites first, then click Prepare Outreach Drafts.
            </p>
          </div>
        ) : (
          pendingOrApprovedDrafts.map((draft) => {
            const bizHours = getRecipientBusinessHoursInfo(draft.country);
            const isEditing = editingDraftId === draft.id;

            return (
              <div
                key={draft.id}
                className="rounded-lg border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900"
              >
                <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-4 dark:border-slate-800">
                  <div>
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                        {draft.domainName}
                      </span>
                      <span className="text-slate-400 dark:text-slate-500">·</span>
                      <span className="font-mono-tabular text-xs text-slate-700 dark:text-slate-300">
                        {draft.toEmail}
                      </span>
                      <span className="text-slate-400 dark:text-slate-500">·</span>
                      <span className="text-xs text-slate-600 dark:text-slate-400">
                        {draft.country} ({draft.category})
                      </span>
                      {draft.isNegotiation && (
                        <>
                          <span className="text-slate-400 dark:text-slate-500">·</span>
                          <span className="rounded bg-blue-50 px-2 py-0.5 text-xs font-medium text-blue-800 dark:bg-blue-950/60 dark:text-blue-300">
                            {draft.negotiationStage === 4
                              ? `Deal Confirmation (${draft.dealPrice || draft.negotiationOffer || 'Agreed'})`
                              : draft.negotiationStage === 3
                                ? 'Negotiation Stage 3 (Best Rate Request)'
                                : `Negotiation Stage ${draft.negotiationStage || 1} (${draft.negotiationOffer})`}
                          </span>
                        </>
                      )}
                      {draft.isGeminiGenerated && (
                        <span className="rounded bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300">
                          Gemini Draft
                        </span>
                      )}
                      {draft.isEdited && !draft.isGeminiGenerated && (
                        <span className="rounded bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                          Manually Edited
                        </span>
                      )}
                      {draft.approvalStatus === 'Approved' && draft.queuedForAutoSend && (
                        <span className="inline-flex items-center gap-1 rounded bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                          <Clock className="h-3 w-3" />
                          {sendingDraftId === draft.id
                            ? 'Sending now...'
                            : (() => {
                                const sec = Math.max(
                                  0,
                                  Math.ceil(
                                    ((draft.scheduledSendAtMs ?? queueNowMs) -
                                      queueNowMs) /
                                      1000
                                  )
                                );
                                return sec > 1
                                  ? `Auto-Send in ${formatCountdownSeconds(sec)}`
                                  : 'Queued (Sending shortly)';
                              })()}
                        </span>
                      )}
                      {draft.isFollowUp && (
                        <>
                          <span className="text-slate-400 dark:text-slate-500">·</span>
                          <span className="text-xs font-medium text-amber-700 dark:text-amber-400">
                            Follow-up #{draft.followUpNumber}
                          </span>
                        </>
                      )}
                    </div>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                      Recipient Local Time: {bizHours.localTimeLabel} —{' '}
                      <span
                        className={
                          bizHours.inBusinessHours
                            ? 'font-medium text-emerald-700 dark:text-emerald-400'
                            : 'font-medium text-amber-700 dark:text-amber-400'
                        }
                      >
                        {bizHours.inBusinessHours
                          ? 'Inside business hours'
                          : 'Outside business hours'}
                      </span>
                      {' · '}
                      Status:{' '}
                      <span
                        className={
                          draft.approvalStatus === 'Approved'
                            ? 'font-medium text-emerald-700 dark:text-emerald-400'
                            : 'font-medium text-slate-700 dark:text-slate-300'
                        }
                      >
                        {draft.approvalStatus === 'Approved' && draft.queuedForAutoSend
                          ? `Approved · Queued${draft.scheduledForPKT ? ` (${draft.scheduledForPKT})` : ''}`
                          : draft.approvalStatus}
                      </span>
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {onGenerateAiDraftSingle && (
                      <button
                        type="button"
                        disabled={
                          isGeneratingAiBatch ||
                          generatingAiDraftId === draft.id ||
                          sendingDraftId === draft.id
                        }
                        onClick={() => onGenerateAiDraftSingle(draft)}
                        title="Generate or refine subject and body with Gemini AI (never sends automatically)"
                        className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-medium text-blue-800 hover:bg-blue-100 disabled:opacity-50 dark:border-blue-800/80 dark:bg-blue-950/50 dark:text-blue-300 dark:hover:bg-blue-900/50 whitespace-nowrap"
                      >
                        {generatingAiDraftId === draft.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Sparkles className="h-3.5 w-3.5" />
                        )}
                        {generatingAiDraftId === draft.id
                          ? 'Generating...'
                          : 'Generate with Gemini'}
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={sendingDraftId === draft.id}
                      onClick={() =>
                        setEditingDraftId(isEditing ? null : draft.id)
                      }
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 whitespace-nowrap"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                      {isEditing ? 'Done Editing' : 'Edit'}
                    </button>

                    {(draft.approvalStatus === 'Pending Approval' ||
                      draft.approvalStatus === 'Draft') && (
                      <button
                        type="button"
                        onClick={() => onApproveDraft(draft.id)}
                        title="Approve and add to the automatic Gmail sending queue"
                        className="inline-flex items-center gap-1 rounded-md border border-emerald-700 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-800 hover:bg-emerald-100 dark:border-emerald-600 dark:bg-emerald-950/60 dark:text-emerald-300 dark:hover:bg-emerald-900/60 whitespace-nowrap"
                      >
                        <Check className="h-3.5 w-3.5" />
                        Approve
                      </button>
                    )}

                    {draft.approvalStatus === 'Approved' &&
                      draft.queuedForAutoSend &&
                      onUnapproveDraft &&
                      sendingDraftId !== draft.id && (
                        <button
                          type="button"
                          onClick={() => onUnapproveDraft(draft.id)}
                          title="Remove from automatic sending queue and return to Pending Approval"
                          className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-800 hover:bg-amber-100 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-300 dark:hover:bg-amber-900/50 whitespace-nowrap"
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          Remove from Queue
                        </button>
                      )}

                    <button
                      type="button"
                      disabled={
                        settings.outreachPaused ||
                        Boolean(sendingDraftId)
                      }
                      onClick={() =>
                        !connectedEmail || !hasGmailToken
                          ? onRequireSignIn()
                          : onSendApprovedSingle(draft)
                      }
                      className="inline-flex items-center gap-1 rounded-md bg-blue-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
                    >
                      {sendingDraftId === draft.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Send className="h-3.5 w-3.5" />
                      )}
                      {sendingDraftId === draft.id
                        ? 'Sending...'
                        : !connectedEmail || !hasGmailToken
                          ? 'Authorize & Send'
                          : 'Send Now'}
                    </button>

                    <button
                      type="button"
                      onClick={() => onSkipDraft(draft.id)}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700 whitespace-nowrap"
                    >
                      <SkipForward className="h-3.5 w-3.5" />
                      Skip
                    </button>
                  </div>
                </div>

                {isEditing ? (
                  <div className="mt-4 space-y-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                        To Email
                      </label>
                      <input
                        type="email"
                        value={draft.toEmail}
                        onChange={(e) =>
                          onUpdateDraft(draft.id, { toEmail: e.target.value })
                        }
                        className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 font-mono-tabular text-xs text-slate-900 focus:border-blue-700 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:border-blue-500"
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
                          onUpdateDraft(draft.id, { subject: e.target.value })
                        }
                        className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-900 focus:border-blue-700 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:border-blue-500"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                        Body
                      </label>
                      <textarea
                        rows={10}
                        value={draft.body}
                        onChange={(e) =>
                          onUpdateDraft(draft.id, { body: e.target.value })
                        }
                        className="mt-1 w-full rounded-md border border-slate-200 bg-white p-3 text-xs leading-relaxed text-slate-900 focus:border-blue-700 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:border-blue-500"
                      />
                    </div>
                  </div>
                ) : (
                  <div className="mt-4">
                    <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      Subject: {draft.subject}
                    </p>
                    <pre className="mt-2 whitespace-pre-wrap rounded-md border border-slate-100 bg-slate-50 p-4 font-sans text-xs leading-relaxed text-slate-700 dark:border-slate-800 dark:bg-slate-800/60 dark:text-slate-300">
                      {draft.body}
                    </pre>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Processed History */}
      {sentOrProcessedDrafts.length > 0 && (
        <div className="rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <div className="border-b border-slate-200 px-6 py-3.5 dark:border-slate-800">
            <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              Processed Draft History ({sentOrProcessedDrafts.length})
            </h3>
          </div>
          <div className="divide-y divide-slate-100 text-xs dark:divide-slate-800">
            {sentOrProcessedDrafts.map((d) => (
              <div
                key={d.id}
                className="flex flex-wrap items-center justify-between gap-2 px-6 py-3"
              >
                <div>
                  <span className="font-medium text-slate-900 dark:text-slate-100">{d.domainName}</span>
                  <span className="mx-2 text-slate-400 dark:text-slate-500">·</span>
                  <span className="font-mono-tabular text-slate-600 dark:text-slate-400">{d.toEmail}</span>
                  {d.errorReason && (
                    <span className="ml-2 text-rose-700 dark:text-rose-400">({d.errorReason})</span>
                  )}
                </div>
                <div className="flex items-center gap-3">
                  {d.approvalStatus === 'Failed' && (
                    <button
                      type="button"
                      onClick={() => onRetryDraft(d.id)}
                      className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                    >
                      <RotateCcw className="h-3 w-3" />
                      Retry
                    </button>
                  )}
                  <span
                    className={`font-medium ${
                      d.approvalStatus === 'Sent'
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : d.approvalStatus === 'Failed'
                          ? 'text-rose-700 dark:text-rose-400'
                          : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {d.approvalStatus}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
