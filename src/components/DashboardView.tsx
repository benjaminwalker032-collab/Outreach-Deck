import React from 'react';
import {
  ArrowRight,
  FileSpreadsheet,
  Mail,
  RefreshCw,
  Search,
  ShieldAlert,
} from 'lucide-react';
import { computeFinalReport, getDailyStatsPKT } from '../services/outreachUtils.ts';
import type {
  ActivityLogEntry,
  OriginalDataRow,
  OutreachDraft,
  OutreachSettings,
  SheetConfig,
  WebsiteRow,
} from '../shared/types.ts';

interface DashboardViewProps {
  sites: WebsiteRow[];
  originalRows: OriginalDataRow[];
  drafts: OutreachDraft[];
  activityLog: ActivityLogEntry[];
  settings: OutreachSettings;
  sheetConfig: SheetConfig;
  connectedEmail: string | null;
  onNavigate: (tab: 'dashboard' | 'websites' | 'research' | 'outreach' | 'inbox' | 'report' | 'settings') => void;
  onOpenImport: () => void;
  onRunTestBatch: () => void;
  onEnableFullAutomation: () => void;
  onSignIn: () => void;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  sites,
  originalRows,
  drafts,
  activityLog,
  settings,
  sheetConfig,
  connectedEmail,
  onNavigate,
  onOpenImport,
  onRunTestBatch,
  onEnableFullAutomation,
  onSignIn,
}) => {
  const daily = getDailyStatsPKT(sites, activityLog);
  const report = computeFinalReport(sites, originalRows);
  const pendingApprovals = drafts.filter((d) => d.approvalStatus === 'Pending Approval').length;
  const testBatchSites = sites.slice(0, settings.supervisedBatchSize);
  const testResearchedCount = testBatchSites.filter(
    (s) => s.researchStatus !== 'Pending'
  ).length;
  const testReviewedOrSentCount = testBatchSites.filter(
    (s) => s.emailStatus !== 'Not Started'
  ).length;
  const testBatchReadyToGraduate =
    settings.supervisedTestMode &&
    testBatchSites.length > 0 &&
    testResearchedCount === testBatchSites.length &&
    testReviewedOrSentCount === testBatchSites.length &&
    pendingApprovals === 0;

  return (
    <div className="space-y-6">
      {/* Compliance / Pause Banner */}
      {settings.outreachPaused && (
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-rose-200 bg-rose-50 px-5 py-4">
          <div className="flex items-start gap-3">
            <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-rose-700" />
            <div>
              <p className="text-sm font-semibold text-rose-900">
                Outreach Sending Automatically Paused
              </p>
              <p className="mt-0.5 text-xs text-rose-800">
                {settings.pauseReason ||
                  `Bounce rate (${report.outreach.bounceRatePercent.toFixed(1)}%) exceeded the ${settings.bounceRateThresholdPercent}% safety threshold.`}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('settings')}
            className="rounded-md bg-rose-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-rose-800 whitespace-nowrap"
          >
            Review in Settings
          </button>
        </div>
      )}

      {/* 4-column KPI strip */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <p className="text-xs font-medium text-slate-500">Research Today (PKT)</p>
          <div className="mt-2 flex items-baseline justify-between">
            <span className="font-mono-tabular text-2xl font-semibold text-slate-900">
              {daily.researchedToday} / {settings.dailyResearchLimit}
            </span>
            <span className="font-mono-tabular text-xs text-slate-500">
              {report.research.researched} total
            </span>
          </div>
          <p className="mt-2 text-xs text-slate-500">
            {report.research.pending} pending · {report.pending.manualResearchNeeded} manual
          </p>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <p className="text-xs font-medium text-slate-500">Emails Sent Today (PKT)</p>
          <div className="mt-2 flex items-baseline justify-between">
            <span className="font-mono-tabular text-2xl font-semibold text-slate-900">
              {daily.sentToday} / {settings.dailyEmailLimit}
            </span>
            <span className="font-mono-tabular text-xs text-slate-500">
              {report.outreach.sent} total sent
            </span>
          </div>
          <p className="mt-2 text-xs text-slate-500">
            Bounce rate{' '}
            <span className="font-mono-tabular font-medium text-slate-700">
              {report.outreach.bounceRatePercent.toFixed(1)}%
            </span>{' '}
            · {report.outreach.failed} failed
          </p>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <p className="text-xs font-medium text-slate-500">Replies & Quoted Prices</p>
          <div className="mt-2 flex items-baseline justify-between">
            <span className="font-mono-tabular text-2xl font-semibold text-slate-900">
              {report.outreach.repliesReceived}
            </span>
            <span className="font-mono-tabular text-xs text-slate-700">
              Avg{' '}
              {report.outreach.averageQuotedPrice !== null
                ? report.outreach.averageQuotedPrice.toFixed(2)
                : 'N/A'}
            </span>
          </div>
          <p className="mt-2 text-xs text-slate-500">
            {report.outreach.quotedPricesCount} price quote(s) · {report.collection.emailsFound} emails found
          </p>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <p className="text-xs font-medium text-slate-500">Pending Approvals</p>
          <div className="mt-2 flex items-baseline justify-between">
            <span className="font-mono-tabular text-2xl font-semibold text-slate-900">
              {pendingApprovals}
            </span>
            <span className="text-xs font-medium text-blue-700">
              {settings.supervisedTestMode ? 'Supervised Test' : 'Full Automation'}
            </span>
          </div>
          <p className="mt-2 text-xs text-slate-500">
            Nothing sends without explicit review
          </p>
        </div>
      </div>

      {/* Main Split: Mode Control & Quick Workflow + Recent Activity */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="space-y-6 lg:col-span-7">
          {/* Supervised Test Mode / Onboarding Card */}
          <div className="rounded-lg border border-slate-200 bg-white p-6">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  {settings.supervisedTestMode
                    ? `Supervised Test Mode (First ${settings.supervisedBatchSize} Sites)`
                    : 'Full Outreach Automation Active'}
                </h2>
                <p className="mt-1 text-sm text-slate-600">
                  {settings.supervisedTestMode
                    ? 'Research and email drafting run on the first 5 sites only. Review and approve every preview before anything is sent.'
                    : `Daily capacity set to ${settings.dailyResearchLimit} research sites and ${settings.dailyEmailLimit} outreach emails with 2–6 minute gaps.`}
                </p>
              </div>
              {testBatchReadyToGraduate && (
                <button
                  type="button"
                  onClick={onEnableFullAutomation}
                  className="rounded-md bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap"
                >
                  Enable Full Automation
                </button>
              )}
            </div>

            <div className="mt-5 grid grid-cols-1 gap-3 border-t border-slate-100 pt-5 sm:grid-cols-3">
              <div>
                <p className="text-xs text-slate-500">Google Workspace</p>
                <p className="mt-1 truncate text-sm font-medium text-slate-900">
                  {connectedEmail || 'Not connected'}
                </p>
                {!connectedEmail && (
                  <button
                    type="button"
                    onClick={onSignIn}
                    className="mt-1.5 text-xs font-medium text-blue-700 hover:underline"
                  >
                    Sign in with Google
                  </button>
                )}
              </div>
              <div>
                <p className="text-xs text-slate-500">Google Sheet Source of Truth</p>
                <p className="mt-1 truncate text-sm font-medium text-slate-900">
                  {sheetConfig.spreadsheetTitle || 'No sheet linked'}
                </p>
                <p className="mt-0.5 font-mono-tabular text-xs text-slate-500">
                  {sheetConfig.lastSyncedPKT ? `Synced ${sheetConfig.lastSyncedPKT}` : 'Not synced yet'}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Test Batch Progress</p>
                <p className="mt-1 font-mono-tabular text-sm font-medium text-slate-900">
                  {testResearchedCount}/{Math.max(testBatchSites.length, settings.supervisedBatchSize)} researched
                </p>
                <p className="mt-0.5 font-mono-tabular text-xs text-slate-500">
                  {testReviewedOrSentCount}/{Math.max(testBatchSites.length, settings.supervisedBatchSize)} email actions
                </p>
              </div>
            </div>

            <div className="mt-5 flex flex-wrap items-center gap-3 border-t border-slate-100 pt-5">
              <button
                type="button"
                onClick={onOpenImport}
                className="inline-flex items-center gap-2 rounded-md border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap"
              >
                <FileSpreadsheet className="h-4 w-4 text-slate-600" />
                Import Sheet / CSV
              </button>
              <button
                type="button"
                onClick={onRunTestBatch}
                disabled={sites.length === 0}
                className="inline-flex items-center gap-2 rounded-md bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
              >
                <Search className="h-4 w-4" />
                {settings.supervisedTestMode ? 'Research First 5 Sites' : 'Run Research Queue'}
              </button>
              <button
                type="button"
                onClick={() => onNavigate('outreach')}
                className="inline-flex items-center gap-2 rounded-md border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap"
              >
                <Mail className="h-4 w-4 text-slate-600" />
                Approval Queue ({pendingApprovals})
              </button>
              <button
                type="button"
                onClick={() => onNavigate('inbox')}
                className="inline-flex items-center gap-2 rounded-md border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap"
              >
                <RefreshCw className="h-4 w-4 text-slate-600" />
                Sync Replies
              </button>
            </div>
          </div>

          {/* Pipeline Breakdown Table */}
          <div className="rounded-lg border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <h3 className="text-sm font-semibold text-slate-900">
                Pipeline Breakdown
              </h3>
              <button
                type="button"
                onClick={() => onNavigate('websites')}
                className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:underline"
              >
                Open Websites Table
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="divide-y divide-slate-100 text-sm">
              <div className="flex items-center justify-between px-6 py-3">
                <span className="text-slate-600">Unique Domains Imported</span>
                <span className="font-mono-tabular font-medium text-slate-900">
                  {report.research.uniqueSites}
                </span>
              </div>
              <div className="flex items-center justify-between px-6 py-3">
                <span className="text-slate-600">Confirmed Countries / Categories</span>
                <span className="font-mono-tabular font-medium text-slate-900">
                  {report.collection.countriesIdentifiedCount} / {report.collection.categoriesIdentifiedCount}
                </span>
              </div>
              <div className="flex items-center justify-between px-6 py-3">
                <span className="text-slate-600">Valid Emails Collected</span>
                <span className="font-mono-tabular font-medium text-emerald-700">
                  {report.collection.emailsFound}
                </span>
              </div>
              <div className="flex items-center justify-between px-6 py-3">
                <span className="text-slate-600">Needs Manual Research / Inaccessible</span>
                <span className="font-mono-tabular font-medium text-amber-700">
                  {report.pending.manualResearchNeeded} / {report.research.inaccessible}
                </span>
              </div>
              <div className="flex items-center justify-between px-6 py-3">
                <span className="text-slate-600">Skipped (No Email / Invalid)</span>
                <span className="font-mono-tabular font-medium text-slate-700">
                  {report.outreach.skipped}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Recent Activity Log (Asia/Karachi) */}
        <div className="rounded-lg border border-slate-200 bg-white lg:col-span-5">
          <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Recent Activity Log
              </h3>
              <p className="text-xs text-slate-500">All timestamps in Asia/Karachi (PKT)</p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('report')}
              className="text-xs font-medium text-blue-700 hover:underline"
            >
              View All
            </button>
          </div>
          {activityLog.length === 0 ? (
            <div className="px-6 py-12 text-center">
              <p className="text-sm font-medium text-slate-900">No activity recorded yet</p>
              <p className="mt-1 text-xs text-slate-500">
                Import your website list or connect a Google Sheet to begin.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100 max-h-[420px] overflow-y-auto">
              {activityLog.slice(0, 14).map((entry) => (
                <div key={entry.id} className="px-6 py-3">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-slate-900">
                      {entry.action}
                      {entry.domainName ? ` · ${entry.domainName}` : ''}
                    </span>
                    <span className="font-mono-tabular text-slate-500 shrink-0">
                      {entry.timestampPKT}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-600">{entry.details}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
