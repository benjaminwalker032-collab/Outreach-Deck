import React from 'react';
import { LogOut, RefreshCw } from 'lucide-react';
import type { OutreachSettings, SheetConfig } from '../shared/types.ts';

interface SettingsViewProps {
  connectedEmail: string | null;
  connectedName: string | null;
  settings: OutreachSettings;
  sheetConfig: SheetConfig;
  onUpdateSettings: (patch: Partial<OutreachSettings>) => void;
  onUpdateSheetConfig: (patch: Partial<SheetConfig>) => void;
  onSignIn: () => void;
  onSignOut: () => void;
  onOpenImport: () => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  connectedEmail,
  connectedName,
  settings,
  sheetConfig,
  onUpdateSettings,
  onUpdateSheetConfig,
  onSignIn,
  onSignOut,
  onOpenImport,
}) => {
  return (
    <div className="space-y-6">
      {/* Connected Account */}
      <div className="rounded-lg border border-slate-200 bg-white p-6">
        <h2 className="text-base font-semibold text-slate-900">
          Connected Google Account
        </h2>
        <p className="mt-1 text-xs text-slate-500">
          Outreach emails and Google Sheet sync run strictly under your authorized Google Workspace account.
        </p>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-4 border-t border-slate-100 pt-4">
          {connectedEmail ? (
            <>
              <div>
                <p className="text-sm font-medium text-slate-900">
                  {connectedName || 'Connected Account'}
                </p>
                <p className="font-mono-tabular text-xs text-slate-600">
                  {connectedEmail}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onSignIn}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Switch / Refresh Token
                </button>
                <button
                  type="button"
                  onClick={onSignOut}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-3.5 py-2 text-xs font-medium text-rose-700 hover:bg-rose-50 whitespace-nowrap"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  Sign Out
                </button>
              </div>
            </>
          ) : (
            <button
              type="button"
              onClick={onSignIn}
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
                <span>Sign in with Google</span>
              </div>
            </button>
          )}
        </div>
      </div>

      {/* Daily Limits & Safety */}
      <div className="rounded-lg border border-slate-200 bg-white p-6">
        <h2 className="text-base font-semibold text-slate-900">
          Daily Limits & Safety Controls
        </h2>
        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">

          <div>
            <label className="block text-xs font-medium text-slate-700">
              Sender Signature Name
            </label>
            <input
              type="text"
              value={settings.senderName}
              onChange={(e) => onUpdateSettings({ senderName: e.target.value })}
              className="mt-1 w-full rounded-md border border-slate-200 px-3 py-1.5 text-sm"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700">
              Agency / Company Name
            </label>
            <input
              type="text"
              value={settings.senderCompany}
              onChange={(e) => onUpdateSettings({ senderCompany: e.target.value })}
              className="mt-1 w-full rounded-md border border-slate-200 px-3 py-1.5 text-sm"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700">
              Daily Research Limit
            </label>
            <input
              type="number"
              min={1}
              max={200}
              value={settings.dailyResearchLimit}
              onChange={(e) =>
                onUpdateSettings({ dailyResearchLimit: Number(e.target.value) || 100 })
              }
              className="mt-1 w-full rounded-md border border-slate-200 px-3 py-1.5 font-mono-tabular text-sm"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700">
              Daily Outreach Email Limit
            </label>
            <input
              type="number"
              min={1}
              max={100}
              value={settings.dailyEmailLimit}
              onChange={(e) =>
                onUpdateSettings({ dailyEmailLimit: Number(e.target.value) || 30 })
              }
              className="mt-1 w-full rounded-md border border-slate-200 px-3 py-1.5 font-mono-tabular text-sm"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700">
              Time Zone (Fixed Agency Standard)
            </label>
            <input
              type="text"
              readOnly
              value="Asia/Karachi (PKT, UTC+05:00)"
              className="mt-1 w-full rounded-md border border-slate-200 bg-slate-50 px-3 py-1.5 font-mono-tabular text-xs text-slate-700"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700">
              Random Delay Gap (Minutes)
            </label>
            <div className="mt-1 flex items-center gap-2">
              <input
                type="number"
                min={1}
                max={30}
                value={settings.minDelayMinutes}
                onChange={(e) =>
                  onUpdateSettings({ minDelayMinutes: Number(e.target.value) || 2 })
                }
                className="w-20 rounded-md border border-slate-200 px-3 py-1.5 font-mono-tabular text-sm"
              />
              <span className="text-xs text-slate-500">to</span>
              <input
                type="number"
                min={1}
                max={60}
                value={settings.maxDelayMinutes}
                onChange={(e) =>
                  onUpdateSettings({ maxDelayMinutes: Number(e.target.value) || 6 })
                }
                className="w-20 rounded-md border border-slate-200 px-3 py-1.5 font-mono-tabular text-sm"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700">
              Bounce Rate Auto-Pause Threshold (%)
            </label>
            <input
              type="number"
              min={1}
              max={25}
              value={settings.bounceRateThresholdPercent}
              onChange={(e) =>
                onUpdateSettings({
                  bounceRateThresholdPercent: Number(e.target.value) || 5,
                })
              }
              className="mt-1 w-full rounded-md border border-slate-200 px-3 py-1.5 font-mono-tabular text-sm"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700">
              Gmail Draft Name
            </label>
            <input
              type="text"
              value={settings.gmailDraftName}
              onChange={(e) => onUpdateSettings({ gmailDraftName: e.target.value })}
              className="mt-1 w-full rounded-md border border-slate-200 px-3 py-1.5 text-sm"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700">
              Max Reasonable Rate vs Original Quote (%)
            </label>
            <input
              type="number"
              min={20}
              max={100}
              value={settings.maxNegotiationBudgetPercent}
              onChange={(e) =>
                onUpdateSettings({
                  maxNegotiationBudgetPercent: Math.max(
                    20,
                    Math.min(100, Number(e.target.value) || 60)
                  ),
                })
              }
              className="mt-1 w-full rounded-md border border-slate-200 px-3 py-1.5 font-mono-tabular text-sm"
            />
          </div>
        </div>

        <div className="mt-5 flex flex-wrap gap-6 border-t border-slate-100 pt-4 text-xs text-slate-700">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={settings.respectBusinessHours}
              onChange={(e) =>
                onUpdateSettings({ respectBusinessHours: e.target.checked })
              }
              className="h-4 w-4 rounded border-slate-300 text-blue-700"
            />
            Respect recipient country business hours during paced queue
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={settings.requireFollowUpApproval}
              onChange={(e) =>
                onUpdateSettings({ requireFollowUpApproval: e.target.checked })
              }
              className="h-4 w-4 rounded border-slate-300 text-blue-700"
            />
            Require manual approval before sending follow-ups (max 2)
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={settings.autoNegotiateStage1}
              onChange={(e) =>
                onUpdateSettings({ autoNegotiateStage1: e.target.checked })
              }
              className="h-4 w-4 rounded border-slate-300 text-blue-700"
            />
            Automatically send Stage 1 negotiation offer (20% of quoted price) on reply sync
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={settings.autoNegotiateStage2}
              onChange={(e) =>
                onUpdateSettings({ autoNegotiateStage2: e.target.checked })
              }
              className="h-4 w-4 rounded border-slate-300 text-blue-700"
            />
            Automatically send Stage 2 negotiation offer (35% of original quote) when Stage 1 is rejected or countered
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={settings.autoNegotiateStage3}
              onChange={(e) =>
                onUpdateSettings({ autoNegotiateStage3: e.target.checked })
              }
              className="h-4 w-4 rounded border-slate-300 text-blue-700"
            />
            Automatically request Stage 3 best discounted rate when Stage 2 is rejected or countered
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={settings.autoDealConfirmation}
              onChange={(e) =>
                onUpdateSettings({ autoDealConfirmation: e.target.checked })
              }
              className="h-4 w-4 rounded border-slate-300 text-blue-700"
            />
            Automatically send Deal Confirmation reply when publisher accepts Stage 1 or Stage 2 offer
          </label>
          {settings.outreachPaused && (
            <button
              type="button"
              onClick={() =>
                onUpdateSettings({ outreachPaused: false, pauseReason: '' })
              }
              className="rounded bg-emerald-700 px-3 py-1 font-medium text-white hover:bg-emerald-800"
            >
              Resume Paused Outreach
            </button>
          )}
        </div>
      </div>

      {/* Google Sheet Tabs Configuration */}
      <div className="rounded-lg border border-slate-200 bg-white p-6">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Google Sheet Source of Truth
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Configure tab names inside spreadsheet {sheetConfig.spreadsheetId || '(none connected)'}.
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenImport}
            className="rounded-md border border-slate-200 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Change / Connect Sheet
          </button>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
          <div>
            <label className="block text-xs font-medium text-slate-700">
              Working Master Tab
            </label>
            <input
              type="text"
              value={sheetConfig.workingTabName}
              onChange={(e) =>
                onUpdateSheetConfig({ workingTabName: e.target.value })
              }
              className="mt-1 w-full rounded-md border border-slate-200 px-3 py-1.5 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700">
              Original Data Tab (Protected)
            </label>
            <input
              type="text"
              value={sheetConfig.originalDataTabName}
              onChange={(e) =>
                onUpdateSheetConfig({ originalDataTabName: e.target.value })
              }
              className="mt-1 w-full rounded-md border border-slate-200 px-3 py-1.5 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700">
              Final Results Tab (Preserved)
            </label>
            <input
              type="text"
              value={sheetConfig.finalResultsTabName}
              onChange={(e) =>
                onUpdateSheetConfig({ finalResultsTabName: e.target.value })
              }
              className="mt-1 w-full rounded-md border border-slate-200 px-3 py-1.5 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700">
              Final Report Tab
            </label>
            <input
              type="text"
              value={sheetConfig.finalReportTabName}
              onChange={(e) =>
                onUpdateSheetConfig({ finalReportTabName: e.target.value })
              }
              className="mt-1 w-full rounded-md border border-slate-200 px-3 py-1.5 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700">
              Activity Log Tab
            </label>
            <input
              type="text"
              value={sheetConfig.activityLogTabName}
              onChange={(e) =>
                onUpdateSheetConfig({ activityLogTabName: e.target.value })
              }
              className="mt-1 w-full rounded-md border border-slate-200 px-3 py-1.5 text-sm"
            />
          </div>
        </div>
      </div>

      {/* Compliance & Daily Workflow Reference */}
      <div className="rounded-lg border border-slate-200 bg-white p-6 text-xs leading-relaxed text-slate-600">
        <h3 className="text-sm font-semibold text-slate-900">
          Daily Workflow & Compliance Notes (GDPR / LSSI-CE)
        </h3>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li>
            All B2B publisher emails include clear sender identification and a one-reply opt-out instruction for GDPR and Spanish LSSI-CE compliance.
          </li>
          <li>
            Research only records publicly visible editorial/advertising contacts and confirmed legal-notice countries; unconfirmed fields remain Unknown or Not Found.
          </li>
          <li>
            See <span className="font-mono-tabular font-medium text-slate-800">SETUP_GUIDE.md</span> and <span className="font-mono-tabular font-medium text-slate-800">README.md</span> in the project root for full Google Workspace credential and daily capacity instructions.
          </li>
        </ul>
      </div>
    </div>
  );
};
