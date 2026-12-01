import React, { useMemo, useState } from 'react';
import { DollarSign, MailPlus, RefreshCw } from 'lucide-react';
import { daysBetweenPKT } from '../shared/timezone.ts';
import { extractNumericPrice } from '../shared/urlUtils.ts';
import type { GmailReplyItem, WebsiteRow } from '../shared/types.ts';

interface InboxRepliesViewProps {
  sites: WebsiteRow[];
  replies: GmailReplyItem[];
  isSyncingReplies: boolean;
  connectedEmail: string | null;
  onSyncReplies: () => void;
  onQueueFollowUp: (site: WebsiteRow, followUpNumber: number) => void;
  onRequireSignIn: () => void;
}

export const InboxRepliesView: React.FC<InboxRepliesViewProps> = ({
  sites,
  replies,
  isSyncingReplies,
  connectedEmail,
  onSyncReplies,
  onQueueFollowUp,
  onRequireSignIn,
}) => {
  const [subTab, setSubTab] = useState<'all' | 'negotiation' | 'followups'>('all');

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
          s.replyStatus === 'Replied — Price Quoted' || Boolean(s.quotedPrice.trim())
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

  const followUpCandidates = useMemo(() => {
    return sites
      .filter(
        (s) =>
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

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-slate-200 bg-white p-5">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Inbox, Replies & Follow-Ups
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
            Reads Gmail outreach threads, classifies replies, extracts prices & terms, and tracks 5/10-day PKT follow-ups.
          </p>
        </div>

        {!connectedEmail ? (
          <button
            type="button"
            onClick={onRequireSignIn}
            className="rounded-md bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap"
          >
            Connect Gmail to Sync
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

      {/* Sub-tabs */}
      <div className="flex flex-wrap gap-1 rounded-lg border border-slate-200 bg-white p-1.5">
        <button
          type="button"
          onClick={() => setSubTab('all')}
          className={`rounded-md px-3.5 py-2 text-xs font-medium whitespace-nowrap ${
            subTab === 'all' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
          }`}
        >
          Classified Replies ({replies.length})
        </button>
        <button
          type="button"
          onClick={() => setSubTab('negotiation')}
          className={`rounded-md px-3.5 py-2 text-xs font-medium whitespace-nowrap ${
            subTab === 'negotiation'
              ? 'bg-slate-900 text-white'
              : 'text-slate-600 hover:bg-slate-100'
          }`}
        >
          Negotiation Queue ({negotiationQueue.length})
        </button>
        <button
          type="button"
          onClick={() => setSubTab('followups')}
          className={`rounded-md px-3.5 py-2 text-xs font-medium whitespace-nowrap ${
            subTab === 'followups'
              ? 'bg-slate-900 text-white'
              : 'text-slate-600 hover:bg-slate-100'
          }`}
        >
          Follow-Up Suggestions ({followUpCandidates.filter((f) => f.due).length} due)
        </button>
      </div>

      {subTab === 'all' && (
        <div className="rounded-lg border border-slate-200 bg-white">
          {replies.length === 0 ? (
            <div className="px-6 py-12 text-center">
              <p className="text-sm font-medium text-slate-900">
                No publisher replies synced yet
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Click Sync Gmail Replies after sending outreach emails to inspect threads and classify responses.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {replies.map((r) => (
                <div key={r.messageId} className="p-6">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="font-semibold text-slate-900">
                        {r.domainName}
                      </span>
                      <span className="text-slate-400">·</span>
                      <span className="font-mono-tabular text-xs text-slate-600">
                        {r.fromEmail}
                      </span>
                      <span className="text-slate-400">·</span>
                      <span
                        className={`text-xs font-medium ${
                          r.classification === 'Interested' ||
                          r.classification === 'Price Quoted'
                            ? 'text-emerald-700'
                            : r.classification === 'Bounced' ||
                                r.classification === 'Declined'
                              ? 'text-rose-700'
                              : 'text-amber-700'
                        }`}
                      >
                        {r.classification}
                      </span>
                    </div>
                    <span className="font-mono-tabular text-xs text-slate-500">
                      {r.receivedAtPKT}
                    </span>
                  </div>
                  <p className="mt-1 text-xs font-medium text-slate-800">{r.subject}</p>
                  <p className="mt-2 whitespace-pre-wrap text-xs leading-relaxed text-slate-600">
                    {r.bodyText.slice(0, 600)}
                  </p>
                  {(r.extractedPrice || r.extractedTerms) && (
                    <div className="mt-3 flex flex-wrap gap-4 border-t border-slate-100 pt-3 text-xs text-slate-700">
                      {r.extractedPrice && (
                        <span>
                          Quoted Price:{' '}
                          <strong className="font-mono-tabular text-emerald-700">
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
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {subTab === 'negotiation' && (
        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
          {negotiationQueue.length === 0 ? (
            <div className="px-6 py-12 text-center text-xs text-slate-500">
              No price quotes extracted yet. Sites with quoted prices appear here sorted by price and fit.
            </div>
          ) : (
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <th className="px-4 py-3 font-medium">Domain</th>
                  <th className="px-4 py-3 font-medium">Fit Score</th>
                  <th className="px-4 py-3 font-medium">Category</th>
                  <th className="px-4 py-3 font-medium text-right">Quoted Price</th>
                  <th className="px-4 py-3 font-medium">Terms Offered</th>
                  <th className="px-4 py-3 font-medium">Contact Email</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {negotiationQueue.map(({ site }) => (
                  <tr key={site.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 font-medium text-slate-900">
                      {site.domainName}
                    </td>
                    <td className="px-4 py-3">{site.fitScore}</td>
                    <td className="px-4 py-3 text-slate-600">{site.category}</td>
                    <td className="px-4 py-3 text-right font-mono-tabular font-semibold text-emerald-700">
                      <span className="inline-flex items-center gap-1">
                        <DollarSign className="h-3 w-3" />
                        {site.quotedPrice}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-slate-700">
                      {site.termsOffered || '—'}
                    </td>
                    <td className="px-4 py-3 font-mono-tabular text-slate-600">
                      {site.contactEmail}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {subTab === 'followups' && (
        <div className="rounded-lg border border-slate-200 bg-white">
          {followUpCandidates.length === 0 ? (
            <div className="px-6 py-12 text-center text-xs text-slate-500">
              No sent threads awaiting follow-up. Follow-ups are suggested at 5 days and 10 days (max 2) in Asia/Karachi time.
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {followUpCandidates.map(
                ({ site, elapsedDays, targetFollowUp, due, requiredDays }) => (
                  <div
                    key={site.id}
                    className="flex flex-wrap items-center justify-between gap-4 px-6 py-4"
                  >
                    <div>
                      <div className="flex items-center gap-2 text-sm">
                        <span className="font-semibold text-slate-900">
                          {site.domainName}
                        </span>
                        <span className="text-slate-400">·</span>
                        <span className="font-mono-tabular text-xs text-slate-600">
                          {site.contactEmail}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-slate-500">
                        Sent {site.emailSentDate} ·{' '}
                        <span className="font-mono-tabular">{elapsedDays}</span> day(s) elapsed ·
                        Follow-up #{targetFollowUp} (threshold {requiredDays} days)
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => onQueueFollowUp(site, targetFollowUp)}
                      className={`inline-flex items-center gap-1.5 rounded-md px-3.5 py-2 text-xs font-medium whitespace-nowrap ${
                        due
                          ? 'bg-blue-700 text-white hover:bg-blue-800'
                          : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <MailPlus className="h-3.5 w-3.5" />
                      {due ? `Queue Follow-Up #${targetFollowUp}` : 'Queue Early Draft'}
                    </button>
                  </div>
                )
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
