import React, { useState } from 'react';
import {
  AlertCircle,
  Check,
  Clock,
  Edit3,
  FileText,
  Loader2,
  Mail,
  Play,
  RotateCcw,
  Send,
  ShieldAlert,
  SkipForward,
  Square,
} from 'lucide-react';
import { getRecipientBusinessHoursInfo } from '../shared/timezone.ts';
import { DEFAULT_SETTINGS, personalizeTemplate } from '../services/outreachUtils.ts';
import type {
  OutreachDraft,
  OutreachSettings,
  SiteLanguage,
  WebsiteRow,
} from '../shared/types.ts';

interface EmailOutreachViewProps {
  sites: WebsiteRow[];
  drafts: OutreachDraft[];
  settings: OutreachSettings;
  connectedEmail: string | null;
  hasGmailToken: boolean;
  draftLoadStatus: string;
  sentToday: number;
  sendingDraftId: string | null;
  isSendingQueue: boolean;
  queueCountdownSec: number | null;
  onLoadGmailDraft: () => void;
  onUpdateSettings: (patch: Partial<OutreachSettings>) => void;
  onGenerateDrafts: () => void;
  onUpdateDraft: (draftId: string, patch: Partial<OutreachDraft>) => void;
  onApproveDraft: (draftId: string) => void;
  onSkipDraft: (draftId: string) => void;
  onRetryDraft: (draftId: string) => void;
  onSendApprovedSingle: (draft: OutreachDraft) => void;
  onStartPacedQueue: () => void;
  onStopPacedQueue: () => void;
  onRequireSignIn: () => void;
}

export const EmailOutreachView: React.FC<EmailOutreachViewProps> = ({
  sites,
  drafts,
  settings,
  connectedEmail,
  hasGmailToken,
  draftLoadStatus,
  sentToday,
  sendingDraftId,
  isSendingQueue,
  queueCountdownSec,
  onLoadGmailDraft,
  onUpdateSettings,
  onGenerateDrafts,
  onUpdateDraft,
  onApproveDraft,
  onSkipDraft,
  onRetryDraft,
  onSendApprovedSingle,
  onStartPacedQueue,
  onStopPacedQueue,
  onRequireSignIn,
}) => {
  const [templateLang, setTemplateLang] = useState<'en' | 'es'>('en');
  const [editingDraftId, setEditingDraftId] = useState<string | null>(null);
  const [showTemplates, setShowTemplates] = useState(false);

  const pendingOrApprovedDrafts = drafts.filter(
    (d) => d.approvalStatus === 'Pending Approval' || d.approvalStatus === 'Approved'
  );
  const approvedCount = drafts.filter((d) => d.approvalStatus === 'Approved').length;
  const sentOrProcessedDrafts = drafts.filter(
    (d) =>
      d.approvalStatus === 'Sent' ||
      d.approvalStatus === 'Failed' ||
      d.approvalStatus === 'Skipped'
  );

  const handleToggleDraftLanguage = (draft: OutreachDraft, nextLang: SiteLanguage) => {
    const site = sites.find((s) => s.id === draft.siteId);
    if (!site) return;
    const rawSubj =
      nextLang === 'es' ? settings.spanishSubject : settings.englishSubject;
    const rawBody =
      nextLang === 'es' ? settings.spanishBody : settings.englishBody;
    onUpdateDraft(draft.id, {
      language: nextLang,
      subject: personalizeTemplate(rawSubj, site, settings, connectedEmail || ''),
      body: personalizeTemplate(rawBody, site, settings, connectedEmail || ''),
    });
  };

  return (
    <div className="space-y-6">
      {/* Sender & Draft Controls */}
      <div className="rounded-lg border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Email Composer & Approval Queue
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Sender:{' '}
              <span className="font-medium text-slate-800">
                {settings.senderName}
              </span>{' '}
              ({connectedEmail || 'Gmail not connected'}) · Today (PKT):{' '}
              <span className="font-mono-tabular font-medium text-slate-800">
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
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
              >
                <FileText className="h-3.5 w-3.5" />
                Load Gmail Draft
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowTemplates((v) => !v)}
              className="rounded-md border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              {showTemplates ? 'Hide Templates' : 'Edit EN / ES Templates'}
            </button>
            <button
              type="button"
              onClick={onGenerateDrafts}
              disabled={sites.length === 0}
              className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
            >
              <Mail className="h-3.5 w-3.5" />
              Prepare Outreach Drafts
            </button>
          </div>
        </div>

        {(!connectedEmail || !hasGmailToken) && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-md border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900">
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0 text-amber-700" />
              <span>
                {!connectedEmail
                  ? 'Sign in with your Google account to send outreach emails via Gmail.'
                  : 'Your Gmail sending session expired or needs re-authorization before emails can be sent.'}
              </span>
            </div>
            <button
              type="button"
              onClick={onRequireSignIn}
              className="rounded border border-amber-300 bg-white px-2.5 py-1 text-xs font-medium text-amber-900 hover:bg-amber-100 whitespace-nowrap"
            >
              {connectedEmail ? 'Reconnect Gmail' : 'Sign in with Google'}
            </button>
          </div>
        )}

        {draftLoadStatus && (
          <p className="mt-3 text-xs text-slate-600">{draftLoadStatus}</p>
        )}

        {settings.outreachPaused && (
          <div className="mt-4 flex items-center gap-2 rounded-md border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-800">
            <ShieldAlert className="h-4 w-4 shrink-0 text-rose-700" />
            <span>
              Sending is paused: {settings.pauseReason || 'Bounce rate exceeded 5%'}.
            </span>
          </div>
        )}
      </div>

      {/* Template Editor Drawer */}
      {showTemplates && (
        <div className="rounded-lg border border-slate-200 bg-white p-6">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Outreach Templates (EN / ES)
              </h3>
              <p className="text-xs text-slate-500">
                Placeholders: {'{{domain}}'}, {'[Domain Name]'}, {'{{category}}'}, {'{{senderName}}'}, {'{{senderEmail}}'}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  onUpdateSettings(
                    templateLang === 'en'
                      ? {
                          englishSubject: DEFAULT_SETTINGS.englishSubject,
                          englishBody: DEFAULT_SETTINGS.englishBody,
                        }
                      : {
                          spanishSubject: DEFAULT_SETTINGS.spanishSubject,
                          spanishBody: DEFAULT_SETTINGS.spanishBody,
                        }
                  )
                }
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <RotateCcw className="h-3 w-3" />
                Reset Default
              </button>
              <div className="flex gap-1 rounded-md bg-slate-100 p-1">
                <button
                  type="button"
                  onClick={() => setTemplateLang('en')}
                  className={`rounded px-3 py-1 text-xs font-medium ${
                    templateLang === 'en' ? 'bg-white text-slate-900' : 'text-slate-600'
                  }`}
                >
                  English
                </button>
                <button
                  type="button"
                  onClick={() => setTemplateLang('es')}
                  className={`rounded px-3 py-1 text-xs font-medium ${
                    templateLang === 'es' ? 'bg-white text-slate-900' : 'text-slate-600'
                  }`}
                >
                  Español
                </button>
              </div>
            </div>
          </div>

          <div className="mt-4 space-y-3">
            <div>
              <label className="block text-xs font-medium text-slate-700">Subject</label>
              <input
                type="text"
                value={
                  templateLang === 'en' ? settings.englishSubject : settings.spanishSubject
                }
                onChange={(e) =>
                  onUpdateSettings(
                    templateLang === 'en'
                      ? { englishSubject: e.target.value }
                      : { spanishSubject: e.target.value }
                  )
                }
                className="mt-1 w-full rounded-md border border-slate-200 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Body</label>
              <textarea
                rows={12}
                value={templateLang === 'en' ? settings.englishBody : settings.spanishBody}
                onChange={(e) =>
                  onUpdateSettings(
                    templateLang === 'en'
                      ? { englishBody: e.target.value }
                      : { spanishBody: e.target.value }
                  )
                }
                className="mt-1 w-full rounded-md border border-slate-200 p-3 font-sans text-xs leading-relaxed"
              />
            </div>
          </div>
        </div>
      )}

      {/* Paced Queue Bar */}
      {approvedCount > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-blue-200 bg-blue-50 px-5 py-4">
          <div className="flex items-center gap-3">
            <Clock className="h-5 w-5 text-blue-700" />
            <div>
              <p className="text-sm font-semibold text-blue-950">
                {approvedCount} Approved Email(s) Ready to Send
              </p>
              <p className="text-xs text-blue-800">
                {isSendingQueue && queueCountdownSec !== null
                  ? `Paced queue active — next send in ${Math.floor(queueCountdownSec / 60)}m ${queueCountdownSec % 60}s`
                  : `Paced sender spreads emails with random ${settings.minDelayMinutes}–${settings.maxDelayMinutes} minute gaps.`}
              </p>
            </div>
          </div>
          {isSendingQueue ? (
            <button
              type="button"
              onClick={onStopPacedQueue}
              className="inline-flex items-center gap-1.5 rounded-md bg-rose-700 px-4 py-2 text-xs font-medium text-white hover:bg-rose-800 whitespace-nowrap"
            >
              <Square className="h-3.5 w-3.5" />
              Pause Queue
            </button>
          ) : (
            <button
              type="button"
              disabled={settings.outreachPaused || Boolean(sendingDraftId)}
              onClick={
                !connectedEmail || !hasGmailToken
                  ? onRequireSignIn
                  : onStartPacedQueue
              }
              className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
            >
              <Play className="h-3.5 w-3.5" />
              {!connectedEmail || !hasGmailToken
                ? 'Authorize Gmail to Start Queue'
                : 'Start Paced Send Queue'}
            </button>
          )}
        </div>
      )}

      {/* Draft Previews */}
      <div className="space-y-4">
        {pendingOrApprovedDrafts.length === 0 ? (
          <div className="rounded-lg border border-slate-200 bg-white px-6 py-12 text-center">
            <p className="text-sm font-medium text-slate-900">
              No outreach previews in the approval queue
            </p>
            <p className="mt-1 text-xs text-slate-500">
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
                className="rounded-lg border border-slate-200 bg-white p-6"
              >
                <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-4">
                  <div>
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="font-semibold text-slate-900">
                        {draft.domainName}
                      </span>
                      <span className="text-slate-400">·</span>
                      <span className="font-mono-tabular text-xs text-slate-700">
                        {draft.toEmail}
                      </span>
                      <span className="text-slate-400">·</span>
                      <span className="text-xs text-slate-600">
                        {draft.country} ({draft.category})
                      </span>
                      {draft.isNegotiation && (
                        <>
                          <span className="text-slate-400">·</span>
                          <span className="rounded bg-blue-50 px-2 py-0.5 text-xs font-medium text-blue-800">
                            Negotiation Stage {draft.negotiationStage || 1} ({draft.negotiationOffer})
                          </span>
                        </>
                      )}
                      {draft.isFollowUp && (
                        <>
                          <span className="text-slate-400">·</span>
                          <span className="text-xs font-medium text-amber-700">
                            Follow-up #{draft.followUpNumber}
                          </span>
                        </>
                      )}
                    </div>
                    <p className="mt-1 text-xs text-slate-500">
                      Recipient Local Time: {bizHours.localTimeLabel} —{' '}
                      <span
                        className={
                          bizHours.inBusinessHours
                            ? 'font-medium text-emerald-700'
                            : 'font-medium text-amber-700'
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
                            ? 'font-medium text-emerald-700'
                            : 'font-medium text-slate-700'
                        }
                      >
                        {draft.approvalStatus}
                      </span>
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {!draft.isNegotiation && (
                      <div className="flex rounded-md border border-slate-200 bg-slate-50 p-0.5 text-xs">
                        <button
                          type="button"
                          onClick={() => handleToggleDraftLanguage(draft, 'en')}
                          className={`rounded px-2 py-1 font-medium ${
                            draft.language === 'en'
                              ? 'bg-white text-slate-900'
                              : 'text-slate-600'
                          }`}
                        >
                          EN
                        </button>
                        <button
                          type="button"
                          onClick={() => handleToggleDraftLanguage(draft, 'es')}
                          className={`rounded px-2 py-1 font-medium ${
                            draft.language === 'es'
                              ? 'bg-white text-slate-900'
                              : 'text-slate-600'
                          }`}
                        >
                          ES
                        </button>
                      </div>
                    )}

                    <button
                      type="button"
                      onClick={() =>
                        setEditingDraftId(isEditing ? null : draft.id)
                      }
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                      {isEditing ? 'Done Editing' : 'Edit'}
                    </button>

                    {draft.approvalStatus === 'Pending Approval' && (
                      <button
                        type="button"
                        onClick={() => onApproveDraft(draft.id)}
                        className="inline-flex items-center gap-1 rounded-md border border-emerald-700 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-800 hover:bg-emerald-100 whitespace-nowrap"
                      >
                        <Check className="h-3.5 w-3.5" />
                        Approve
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={
                        settings.outreachPaused ||
                        isSendingQueue ||
                        sendingDraftId === draft.id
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
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 whitespace-nowrap"
                    >
                      <SkipForward className="h-3.5 w-3.5" />
                      Skip
                    </button>
                  </div>
                </div>

                {isEditing ? (
                  <div className="mt-4 space-y-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700">
                        To Email
                      </label>
                      <input
                        type="email"
                        value={draft.toEmail}
                        onChange={(e) =>
                          onUpdateDraft(draft.id, { toEmail: e.target.value })
                        }
                        className="mt-1 w-full rounded-md border border-slate-200 px-3 py-1.5 font-mono-tabular text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700">
                        Subject
                      </label>
                      <input
                        type="text"
                        value={draft.subject}
                        onChange={(e) =>
                          onUpdateDraft(draft.id, { subject: e.target.value })
                        }
                        className="mt-1 w-full rounded-md border border-slate-200 px-3 py-1.5 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700">
                        Body
                      </label>
                      <textarea
                        rows={10}
                        value={draft.body}
                        onChange={(e) =>
                          onUpdateDraft(draft.id, { body: e.target.value })
                        }
                        className="mt-1 w-full rounded-md border border-slate-200 p-3 text-xs leading-relaxed"
                      />
                    </div>
                  </div>
                ) : (
                  <div className="mt-4">
                    <p className="text-xs font-semibold text-slate-900">
                      Subject: {draft.subject}
                    </p>
                    <pre className="mt-2 whitespace-pre-wrap rounded-md border border-slate-100 bg-slate-50 p-4 font-sans text-xs leading-relaxed text-slate-700">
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
        <div className="rounded-lg border border-slate-200 bg-white">
          <div className="border-b border-slate-200 px-6 py-3.5">
            <h3 className="text-xs font-semibold text-slate-900">
              Processed Draft History ({sentOrProcessedDrafts.length})
            </h3>
          </div>
          <div className="divide-y divide-slate-100 text-xs">
            {sentOrProcessedDrafts.map((d) => (
              <div
                key={d.id}
                className="flex flex-wrap items-center justify-between gap-2 px-6 py-3"
              >
                <div>
                  <span className="font-medium text-slate-900">{d.domainName}</span>
                  <span className="mx-2 text-slate-400">·</span>
                  <span className="font-mono-tabular text-slate-600">{d.toEmail}</span>
                  {d.errorReason && (
                    <span className="ml-2 text-rose-700">({d.errorReason})</span>
                  )}
                </div>
                <div className="flex items-center gap-3">
                  {d.approvalStatus === 'Failed' && (
                    <button
                      type="button"
                      onClick={() => onRetryDraft(d.id)}
                      className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      <RotateCcw className="h-3 w-3" />
                      Retry
                    </button>
                  )}
                  <span
                    className={`font-medium ${
                      d.approvalStatus === 'Sent'
                        ? 'text-emerald-700'
                        : d.approvalStatus === 'Failed'
                          ? 'text-rose-700'
                          : 'text-slate-500'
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
