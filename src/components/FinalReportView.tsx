import React from 'react';
import { Download, FileSpreadsheet } from 'lucide-react';
import {
  computeFinalReport,
  exportOutreachCsv,
  exportOutreachExcel,
} from '../services/outreachUtils.ts';
import type {
  ActivityLogEntry,
  OriginalDataRow,
  SheetConfig,
  WebsiteRow,
} from '../shared/types.ts';

interface FinalReportViewProps {
  sites: WebsiteRow[];
  originalRows: OriginalDataRow[];
  activityLog: ActivityLogEntry[];
  sheetConfig: SheetConfig;
  writingReport: boolean;
  onWriteReportToSheet: () => void;
}

export const FinalReportView: React.FC<FinalReportViewProps> = ({
  sites,
  originalRows,
  activityLog,
  sheetConfig,
  writingReport,
  onWriteReportToSheet,
}) => {
  const report = computeFinalReport(sites, originalRows);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <div>
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Final Agency Report
          </h2>
          <p className="mt-0.5 font-mono-tabular text-xs text-slate-500 dark:text-slate-400">
            Generated {report.generatedAtPKT} · Target Sheet Tab: {sheetConfig.finalReportTabName}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => exportOutreachCsv(sites)}
            disabled={sites.length === 0}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </button>
          <button
            type="button"
            onClick={() => exportOutreachExcel(sites, originalRows, report, activityLog)}
            disabled={sites.length === 0}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" />
            Export Excel (.xlsx)
          </button>
          <button
            type="button"
            disabled={writingReport || !sheetConfig.spreadsheetId}
            onClick={onWriteReportToSheet}
            className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
          >
            <FileSpreadsheet className="h-3.5 w-3.5" />
            {writingReport ? 'Writing Tab...' : 'Write Report to Google Sheet'}
          </button>
        </div>
      </div>

      {/* 4 Report Sections */}
      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        <div className="rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <div className="border-b border-slate-200 px-6 py-3.5 dark:border-slate-800">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">01. Research</h3>
          </div>
          <div className="divide-y divide-slate-100 text-sm dark:divide-slate-800">
            <div className="flex justify-between px-6 py-3">
              <span className="text-slate-600 dark:text-slate-400">Total Original Rows</span>
              <span className="font-mono-tabular font-semibold text-slate-900 dark:text-slate-100">{report.research.totalOriginalRows}</span>
            </div>
            <div className="flex justify-between px-6 py-3">
              <span className="text-slate-600 dark:text-slate-400">Unique Sites</span>
              <span className="font-mono-tabular font-semibold text-slate-900 dark:text-slate-100">{report.research.uniqueSites}</span>
            </div>
            <div className="flex justify-between px-6 py-3">
              <span className="text-slate-600 dark:text-slate-400">Researched</span>
              <span className="font-mono-tabular font-semibold text-emerald-700 dark:text-emerald-400">{report.research.researched}</span>
            </div>
            <div className="flex justify-between px-6 py-3">
              <span className="text-slate-600 dark:text-slate-400">Accessible Sites</span>
              <span className="font-mono-tabular font-semibold text-slate-900 dark:text-slate-100">{report.research.accessible}</span>
            </div>
            <div className="flex justify-between px-6 py-3">
              <span className="text-slate-600 dark:text-slate-400">Website Inaccessible / Failed</span>
              <span className="font-mono-tabular font-semibold text-rose-700 dark:text-rose-400">
                {report.research.inaccessible} / {report.research.failed}
              </span>
            </div>
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <div className="border-b border-slate-200 px-6 py-3.5 dark:border-slate-800">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">02. Collection</h3>
          </div>
          <div className="divide-y divide-slate-100 text-sm dark:divide-slate-800">
            <div className="flex justify-between px-6 py-3">
              <span className="text-slate-600 dark:text-slate-400">Countries Identified (Sites / Unique)</span>
              <span className="font-mono-tabular font-semibold text-slate-900 dark:text-slate-100">
                {report.collection.countriesIdentifiedCount} / {report.collection.uniqueCountries.length}
              </span>
            </div>
            <div className="flex justify-between px-6 py-3">
              <span className="text-slate-600 dark:text-slate-400">Categories Identified (Sites / Unique)</span>
              <span className="font-mono-tabular font-semibold text-slate-900 dark:text-slate-100">
                {report.collection.categoriesIdentifiedCount} / {report.collection.uniqueCategories.length}
              </span>
            </div>
            <div className="flex justify-between px-6 py-3">
              <span className="text-slate-600 dark:text-slate-400">Emails Found</span>
              <span className="font-mono-tabular font-semibold text-emerald-700 dark:text-emerald-400">{report.collection.emailsFound}</span>
            </div>
            <div className="flex justify-between px-6 py-3">
              <span className="text-slate-600 dark:text-slate-400">Emails Not Found</span>
              <span className="font-mono-tabular font-semibold text-amber-700 dark:text-amber-400">{report.collection.emailsNotFound}</span>
            </div>
            <div className="space-y-1 px-6 py-3 text-xs text-slate-500 dark:text-slate-400">
              <p>Countries: {report.collection.uniqueCountries.join(', ') || 'None confirmed yet'}</p>
              <p>Categories: {report.collection.uniqueCategories.join(', ') || 'None confirmed yet'}</p>
            </div>
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <div className="border-b border-slate-200 px-6 py-3.5 dark:border-slate-800">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">03. Outreach</h3>
          </div>
          <div className="divide-y divide-slate-100 text-sm dark:divide-slate-800">
            <div className="flex justify-between px-6 py-3">
              <span className="text-slate-600 dark:text-slate-400">Emails Sent (Gmail Confirmed)</span>
              <span className="font-mono-tabular font-semibold text-emerald-700 dark:text-emerald-400">{report.outreach.sent}</span>
            </div>
            <div className="flex justify-between px-6 py-3">
              <span className="text-slate-600 dark:text-slate-400">Failed Sends</span>
              <span className="font-mono-tabular font-semibold text-rose-700 dark:text-rose-400">{report.outreach.failed}</span>
            </div>
            <div className="flex justify-between px-6 py-3">
              <span className="text-slate-600 dark:text-slate-400">Skipped (No Email / Invalid)</span>
              <span className="font-mono-tabular font-semibold text-slate-900 dark:text-slate-100">
                {report.outreach.skipped} ({report.outreach.skippedNoEmail} / {report.outreach.skippedInvalidEmail})
              </span>
            </div>
            <div className="flex justify-between px-6 py-3">
              <span className="text-slate-600 dark:text-slate-400">Replies Received / Bounced</span>
              <span className="font-mono-tabular font-semibold text-slate-900 dark:text-slate-100">
                {report.outreach.repliesReceived} / {report.outreach.bounced} ({report.outreach.bounceRatePercent.toFixed(1)}%)
              </span>
            </div>
            <div className="flex justify-between px-6 py-3">
              <span className="text-slate-600 dark:text-slate-400">Average Quoted Price</span>
              <span className="font-mono-tabular font-semibold text-slate-900 dark:text-slate-100">
                {report.outreach.averageQuotedPrice !== null
                  ? report.outreach.averageQuotedPrice.toFixed(2)
                  : 'N/A'}
              </span>
            </div>
            <div className="px-6 py-3 text-xs text-slate-500 dark:text-slate-400">
              Gmail Accounts Used: {report.outreach.gmailAccountsUsed.join(', ') || 'None'}
            </div>
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <div className="border-b border-slate-200 px-6 py-3.5 dark:border-slate-800">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">04. Pending & Exceptions</h3>
          </div>
          <div className="divide-y divide-slate-100 text-sm dark:divide-slate-800">
            <div className="flex justify-between px-6 py-3">
              <span className="text-slate-600 dark:text-slate-400">Manual Research Needed</span>
              <span className="font-mono-tabular font-semibold text-amber-700 dark:text-amber-400">{report.pending.manualResearchNeeded}</span>
            </div>
            <div className="flex justify-between px-6 py-3">
              <span className="text-slate-600 dark:text-slate-400">Missing Emails</span>
              <span className="font-mono-tabular font-semibold text-slate-900 dark:text-slate-100">{report.pending.missingEmails}</span>
            </div>
            <div className="flex justify-between px-6 py-3">
              <span className="text-slate-600 dark:text-slate-400">Invalid URLs (Original Data)</span>
              <span className="font-mono-tabular font-semibold text-slate-900 dark:text-slate-100">{report.pending.invalidUrls}</span>
            </div>
            <div className="flex justify-between px-6 py-3">
              <span className="text-slate-600 dark:text-slate-400">Failed Sends</span>
              <span className="font-mono-tabular font-semibold text-rose-700 dark:text-rose-400">{report.pending.failedSends}</span>
            </div>
            <div className="flex justify-between px-6 py-3">
              <span className="text-slate-600 dark:text-slate-400">Other Issues (Manual Action)</span>
              <span className="font-mono-tabular font-semibold text-slate-900 dark:text-slate-100">{report.pending.otherIssues}</span>
            </div>
          </div>
        </div>
      </div>

      {/* Full Activity Log */}
      <div className="rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="border-b border-slate-200 px-6 py-4 dark:border-slate-800">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Agency Activity Log (Asia/Karachi PKT)
          </h3>
        </div>
        {activityLog.length === 0 ? (
          <div className="px-6 py-10 text-center text-xs text-slate-500 dark:text-slate-400">
            No activity entries recorded yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-800 dark:bg-slate-800/60 dark:text-slate-400">
                  <th className="px-4 py-2.5 font-medium">Timestamp (PKT)</th>
                  <th className="px-4 py-2.5 font-medium">Action</th>
                  <th className="px-4 py-2.5 font-medium">Domain</th>
                  <th className="px-4 py-2.5 font-medium">Account</th>
                  <th className="px-4 py-2.5 font-medium">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {activityLog.map((entry) => (
                  <tr key={entry.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                    <td className="px-4 py-2.5 font-mono-tabular text-slate-600 dark:text-slate-400 whitespace-nowrap">
                      {entry.timestampPKT}
                    </td>
                    <td className="px-4 py-2.5 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                      {entry.action}
                    </td>
                    <td className="px-4 py-2.5 font-medium text-slate-800 dark:text-slate-200">
                      {entry.domainName || '—'}
                    </td>
                    <td className="px-4 py-2.5 text-slate-600 dark:text-slate-400">{entry.actor}</td>
                    <td className="px-4 py-2.5 text-slate-600 dark:text-slate-400">{entry.details}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
