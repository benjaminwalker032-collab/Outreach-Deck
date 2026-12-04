import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  DollarSign,
  FileText,
  Loader2,
  LogOut,
  Moon,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Sparkles,
  Sun,
} from 'lucide-react';
import {
  DEFAULT_PRICING_CONFIG,
  DEFAULT_STAGE_TEMPLATES,
  calculateStage1Offer,
  calculateStage2Offer,
} from '../shared/negotiationUtils.ts';
import { DEFAULT_SETTINGS } from '../services/outreachUtils.ts';
import type {
  GeminiModelId,
  GeminiStatusInfo,
  OutreachSettings,
  SheetConfig,
} from '../shared/types.ts';

interface SettingsViewProps {
  connectedEmail: string | null;
  connectedName: string | null;
  settings: OutreachSettings;
  sheetConfig: SheetConfig;
  geminiStatus: GeminiStatusInfo;
  theme: 'light' | 'dark';
  onChangeTheme: (theme: 'light' | 'dark') => void;
  onTestGeminiConnection: (modelOverride?: GeminiModelId) => void | Promise<void>;
  onUpdateSettings: (patch: Partial<OutreachSettings>) => void;
  onRefreshTemplates?: () => void;
  onUpdateSheetConfig: (patch: Partial<SheetConfig>) => void;
  onSignIn: (loginHint?: string) => void | Promise<void>;
  onSignOut: () => void;
  onOpenImport: () => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  connectedEmail,
  connectedName,
  settings,
  sheetConfig,
  geminiStatus,
  theme,
  onChangeTheme,
  onTestGeminiConnection,
  onUpdateSettings,
  onRefreshTemplates,
  onUpdateSheetConfig,
  onSignIn,
  onSignOut,
  onOpenImport,
}) => {
  const [targetEmail, setTargetEmail] = useState('');
  const activeModel: GeminiModelId = settings.geminiModel || 'gemini-4-hydrogen';

  const [pricingDraft, setPricingDraft] = useState({
    stage1Percent: settings.stage1Percent ?? DEFAULT_PRICING_CONFIG.stage1Percent,
    stage2Percent: settings.stage2Percent ?? DEFAULT_PRICING_CONFIG.stage2Percent,
    stage1MinPrice: settings.stage1MinPrice ?? DEFAULT_PRICING_CONFIG.stage1MinPrice,
    stage2Increment: settings.stage2Increment ?? DEFAULT_PRICING_CONFIG.stage2Increment,
  });
  const [pricingFeedback, setPricingFeedback] = useState<string>('');

  const [templatesDraft, setTemplatesDraft] = useState({
    stage1Subject: settings.stage1Subject ?? DEFAULT_STAGE_TEMPLATES.stage1Subject,
    stage1Body: settings.stage1Body ?? DEFAULT_STAGE_TEMPLATES.stage1Body,
    stage2Subject: settings.stage2Subject ?? DEFAULT_STAGE_TEMPLATES.stage2Subject,
    stage2Body: settings.stage2Body ?? DEFAULT_STAGE_TEMPLATES.stage2Body,
    stage3Subject: settings.stage3Subject ?? DEFAULT_STAGE_TEMPLATES.stage3Subject,
    stage3Body: settings.stage3Body ?? DEFAULT_STAGE_TEMPLATES.stage3Body,
    dealConfirmationSubject:
      settings.dealConfirmationSubject ?? DEFAULT_STAGE_TEMPLATES.dealConfirmationSubject,
    dealConfirmationBody:
      settings.dealConfirmationBody ?? DEFAULT_STAGE_TEMPLATES.dealConfirmationBody,
    englishSubject: settings.englishSubject ?? DEFAULT_SETTINGS.englishSubject,
    englishBody: settings.englishBody ?? DEFAULT_SETTINGS.englishBody,
  });
  const [templatesFeedback, setTemplatesFeedback] = useState<string>('');

  useEffect(() => {
    setPricingDraft({
      stage1Percent: settings.stage1Percent ?? DEFAULT_PRICING_CONFIG.stage1Percent,
      stage2Percent: settings.stage2Percent ?? DEFAULT_PRICING_CONFIG.stage2Percent,
      stage1MinPrice: settings.stage1MinPrice ?? DEFAULT_PRICING_CONFIG.stage1MinPrice,
      stage2Increment: settings.stage2Increment ?? DEFAULT_PRICING_CONFIG.stage2Increment,
    });
  }, [
    settings.stage1Percent,
    settings.stage2Percent,
    settings.stage1MinPrice,
    settings.stage2Increment,
  ]);

  useEffect(() => {
    setTemplatesDraft({
      stage1Subject: settings.stage1Subject ?? DEFAULT_STAGE_TEMPLATES.stage1Subject,
      stage1Body: settings.stage1Body ?? DEFAULT_STAGE_TEMPLATES.stage1Body,
      stage2Subject: settings.stage2Subject ?? DEFAULT_STAGE_TEMPLATES.stage2Subject,
      stage2Body: settings.stage2Body ?? DEFAULT_STAGE_TEMPLATES.stage2Body,
      stage3Subject: settings.stage3Subject ?? DEFAULT_STAGE_TEMPLATES.stage3Subject,
      stage3Body: settings.stage3Body ?? DEFAULT_STAGE_TEMPLATES.stage3Body,
      dealConfirmationSubject:
        settings.dealConfirmationSubject ?? DEFAULT_STAGE_TEMPLATES.dealConfirmationSubject,
      dealConfirmationBody:
        settings.dealConfirmationBody ?? DEFAULT_STAGE_TEMPLATES.dealConfirmationBody,
      englishSubject: settings.englishSubject ?? DEFAULT_SETTINGS.englishSubject,
      englishBody: settings.englishBody ?? DEFAULT_SETTINGS.englishBody,
    });
  }, [
    settings.stage1Subject,
    settings.stage1Body,
    settings.stage2Subject,
    settings.stage2Body,
    settings.stage3Subject,
    settings.stage3Body,
    settings.dealConfirmationSubject,
    settings.dealConfirmationBody,
    settings.englishSubject,
    settings.englishBody,
  ]);

  const handleSavePricing = () => {
    const normalized = {
      stage1Percent: Math.max(1, Math.min(100, Number(pricingDraft.stage1Percent) || DEFAULT_PRICING_CONFIG.stage1Percent)),
      stage2Percent: Math.max(1, Math.min(100, Number(pricingDraft.stage2Percent) || DEFAULT_PRICING_CONFIG.stage2Percent)),
      stage1MinPrice: Math.max(0, Number.isFinite(Number(pricingDraft.stage1MinPrice)) ? Number(pricingDraft.stage1MinPrice) : DEFAULT_PRICING_CONFIG.stage1MinPrice),
      stage2Increment: Math.max(0, Number.isFinite(Number(pricingDraft.stage2Increment)) ? Number(pricingDraft.stage2Increment) : DEFAULT_PRICING_CONFIG.stage2Increment),
    };
    setPricingDraft(normalized);
    onUpdateSettings(normalized);
    setPricingFeedback(
      'Pricing rules saved for future manual and automated outreach. Historical deals and quotes remain unchanged.'
    );
  };

  const handleRestorePricingDefaults = () => {
    setPricingDraft(DEFAULT_PRICING_CONFIG);
    onUpdateSettings(DEFAULT_PRICING_CONFIG);
    setPricingFeedback('Pricing configuration restored to defaults.');
  };

  const handleSaveTemplates = () => {
    onUpdateSettings({
      stage1Subject: templatesDraft.stage1Subject.trim() || DEFAULT_STAGE_TEMPLATES.stage1Subject,
      stage1Body: templatesDraft.stage1Body.trim() || DEFAULT_STAGE_TEMPLATES.stage1Body,
      stage2Subject: templatesDraft.stage2Subject.trim() || DEFAULT_STAGE_TEMPLATES.stage2Subject,
      stage2Body: templatesDraft.stage2Body.trim() || DEFAULT_STAGE_TEMPLATES.stage2Body,
      stage3Subject: templatesDraft.stage3Subject.trim() || DEFAULT_STAGE_TEMPLATES.stage3Subject,
      stage3Body: templatesDraft.stage3Body.trim() || DEFAULT_STAGE_TEMPLATES.stage3Body,
      dealConfirmationSubject:
        templatesDraft.dealConfirmationSubject.trim() ||
        DEFAULT_STAGE_TEMPLATES.dealConfirmationSubject,
      dealConfirmationBody:
        templatesDraft.dealConfirmationBody.trim() ||
        DEFAULT_STAGE_TEMPLATES.dealConfirmationBody,
      englishSubject: templatesDraft.englishSubject.trim() || DEFAULT_SETTINGS.englishSubject,
      englishBody: templatesDraft.englishBody.trim() || DEFAULT_SETTINGS.englishBody,
    });
    setTemplatesFeedback(
      'English email templates saved. Changes will apply to future outgoing emails without affecting past conversations.'
    );
  };

  const handleRestoreSingleTemplate = (
    key: 'stage1' | 'stage2' | 'stage3' | 'confirmation' | 'initial'
  ) => {
    if (key === 'stage1') {
      const patch = {
        stage1Subject: DEFAULT_STAGE_TEMPLATES.stage1Subject,
        stage1Body: DEFAULT_STAGE_TEMPLATES.stage1Body,
      };
      setTemplatesDraft((prev) => ({ ...prev, ...patch }));
      onUpdateSettings(patch);
      setTemplatesFeedback('Stage 1 email template restored to default.');
    } else if (key === 'stage2') {
      const patch = {
        stage2Subject: DEFAULT_STAGE_TEMPLATES.stage2Subject,
        stage2Body: DEFAULT_STAGE_TEMPLATES.stage2Body,
      };
      setTemplatesDraft((prev) => ({ ...prev, ...patch }));
      onUpdateSettings(patch);
      setTemplatesFeedback('Stage 2 email template restored to default.');
    } else if (key === 'stage3') {
      const patch = {
        stage3Subject: DEFAULT_STAGE_TEMPLATES.stage3Subject,
        stage3Body: DEFAULT_STAGE_TEMPLATES.stage3Body,
      };
      setTemplatesDraft((prev) => ({ ...prev, ...patch }));
      onUpdateSettings(patch);
      setTemplatesFeedback('Stage 3 email template restored to default.');
    } else if (key === 'confirmation') {
      const patch = {
        dealConfirmationSubject: DEFAULT_STAGE_TEMPLATES.dealConfirmationSubject,
        dealConfirmationBody: DEFAULT_STAGE_TEMPLATES.dealConfirmationBody,
      };
      setTemplatesDraft((prev) => ({ ...prev, ...patch }));
      onUpdateSettings(patch);
      setTemplatesFeedback('Confirmation message template restored to default.');
    } else {
      const patch = {
        englishSubject: DEFAULT_SETTINGS.englishSubject,
        englishBody: DEFAULT_SETTINGS.englishBody,
      };
      setTemplatesDraft((prev) => ({ ...prev, ...patch }));
      onUpdateSettings(patch);
      setTemplatesFeedback('Initial outreach email template restored to default.');
    }
  };

  const handleRestoreAllTemplates = () => {
    const patch = {
      stage1Subject: DEFAULT_STAGE_TEMPLATES.stage1Subject,
      stage1Body: DEFAULT_STAGE_TEMPLATES.stage1Body,
      stage2Subject: DEFAULT_STAGE_TEMPLATES.stage2Subject,
      stage2Body: DEFAULT_STAGE_TEMPLATES.stage2Body,
      stage3Subject: DEFAULT_STAGE_TEMPLATES.stage3Subject,
      stage3Body: DEFAULT_STAGE_TEMPLATES.stage3Body,
      dealConfirmationSubject: DEFAULT_STAGE_TEMPLATES.dealConfirmationSubject,
      dealConfirmationBody: DEFAULT_STAGE_TEMPLATES.dealConfirmationBody,
      englishSubject: DEFAULT_SETTINGS.englishSubject,
      englishBody: DEFAULT_SETTINGS.englishBody,
    };
    setTemplatesDraft(patch);
    onUpdateSettings(patch);
    setTemplatesFeedback('All email templates restored to English defaults.');
  };

  const handleRefreshSavedTemplates = () => {
    onRefreshTemplates?.();
    setTemplatesDraft({
      stage1Subject: settings.stage1Subject ?? DEFAULT_STAGE_TEMPLATES.stage1Subject,
      stage1Body: settings.stage1Body ?? DEFAULT_STAGE_TEMPLATES.stage1Body,
      stage2Subject: settings.stage2Subject ?? DEFAULT_STAGE_TEMPLATES.stage2Subject,
      stage2Body: settings.stage2Body ?? DEFAULT_STAGE_TEMPLATES.stage2Body,
      stage3Subject: settings.stage3Subject ?? DEFAULT_STAGE_TEMPLATES.stage3Subject,
      stage3Body: settings.stage3Body ?? DEFAULT_STAGE_TEMPLATES.stage3Body,
      dealConfirmationSubject:
        settings.dealConfirmationSubject ?? DEFAULT_STAGE_TEMPLATES.dealConfirmationSubject,
      dealConfirmationBody:
        settings.dealConfirmationBody ?? DEFAULT_STAGE_TEMPLATES.dealConfirmationBody,
      englishSubject: settings.englishSubject ?? DEFAULT_SETTINGS.englishSubject,
      englishBody: settings.englishBody ?? DEFAULT_SETTINGS.englishBody,
    });
    setTemplatesFeedback(
      'Templates refreshed. All newly generated outreach emails will use the latest saved templates; existing drafts and sent emails remain unchanged.'
    );
  };

  const previewLowStage1 = calculateStage1Offer('$30', pricingDraft);
  const previewLowStage2 = calculateStage2Offer('$30', pricingDraft);
  const previewHighStage1 = calculateStage1Offer('$100', pricingDraft);
  const previewHighStage2 = calculateStage2Offer('$100', pricingDraft);

  return (
    <div className="space-y-6">
      {/* Appearance */}
      <div className="rounded-lg border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Appearance
            </h2>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Choose between Light and Dark mode for OutreachDesk. Your preference is saved locally on this device.
            </p>
          </div>
          <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-1 dark:border-slate-700 dark:bg-slate-800">
            <button
              type="button"
              onClick={() => onChangeTheme('light')}
              aria-pressed={theme === 'light'}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                theme === 'light'
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-slate-100'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <Sun className="h-3.5 w-3.5" />
              Light Mode
            </button>
            <button
              type="button"
              onClick={() => onChangeTheme('dark')}
              aria-pressed={theme === 'dark'}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                theme === 'dark'
                  ? 'bg-blue-700 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <Moon className="h-3.5 w-3.5" />
              Dark Mode
            </button>
          </div>
        </div>
      </div>

      {/* Connected Account */}
      <div className="rounded-lg border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
          Connected Google Account
        </h2>
        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
          Outreach emails and Google Sheet sync run strictly under your authorized Google Workspace account.
        </p>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-4 border-t border-slate-100 pt-4 dark:border-slate-800">
          {connectedEmail ? (
            <>
              <div>
                <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                  {connectedName || 'Connected Account'}
                </p>
                <p className="font-mono-tabular text-xs text-slate-600 dark:text-slate-400">
                  {connectedEmail}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="email"
                  value={targetEmail}
                  onChange={(e) => setTargetEmail(e.target.value)}
                  placeholder="Target Gmail (optional, e.g. benjamin.outreach2@gmail.com)"
                  aria-label="Target Google account email"
                  className="w-64 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-800 placeholder:text-slate-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500"
                />
                <button
                  type="button"
                  onClick={() => onSignIn(targetEmail.trim() || undefined)}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  {targetEmail.trim() ? 'Connect Target Account' : 'Switch / Refresh Token'}
                </button>
                <button
                  type="button"
                  onClick={onSignOut}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-rose-700 hover:bg-rose-50 whitespace-nowrap dark:border-slate-700 dark:bg-slate-800 dark:text-rose-400 dark:hover:bg-rose-950/50"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  Sign Out
                </button>
              </div>
            </>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <input
                type="email"
                value={targetEmail}
                onChange={(e) => setTargetEmail(e.target.value)}
                placeholder="Target Gmail (optional, e.g. benjamin.outreach2@gmail.com)"
                aria-label="Target Google account email"
                className="w-72 rounded-md border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 placeholder:text-slate-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500"
              />
              <button
                type="button"
                onClick={() => onSignIn(targetEmail.trim() || undefined)}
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
            </div>
          )}
        </div>

        <p className="mt-3 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
          Connecting a separate outreach Gmail (such as <span className="font-mono-tabular text-slate-700 dark:text-slate-300">benjamin.outreach2@gmail.com</span>)? Enter the address above and allow popups, then check all Gmail and Google Sheets permission boxes. If Google displays <span className="font-medium text-slate-700 dark:text-slate-300">Access blocked (403: access_denied)</span>, add that email under <span className="font-medium text-slate-700 dark:text-slate-300">Google Cloud Console → OAuth consent screen → Test users</span> for the project owner account.
        </p>
      </div>

      {/* Gemini Connection Status */}
      <div className="rounded-lg border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-blue-700 dark:text-blue-400" />
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Gemini Connection Status
              </h2>
            </div>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Server-side Google Gen AI SDK integration using the runtime <span className="font-mono-tabular font-medium text-slate-700 dark:text-slate-300">GEMINI_API_KEY</span> secret (never exposed in frontend code or browser storage).
            </p>
          </div>

          <button
            type="button"
            disabled={geminiStatus.status === 'testing'}
            onClick={() => onTestGeminiConnection(activeModel)}
            className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-60 whitespace-nowrap"
          >
            {geminiStatus.status === 'testing' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            {geminiStatus.status === 'testing'
              ? 'Testing Connection...'
              : 'Test Gemini Connection'}
          </button>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 border-t border-slate-100 pt-4 dark:border-slate-800 sm:grid-cols-2">
          <div>
            <label
              htmlFor="gemini-model-select"
              className="block text-xs font-medium text-slate-700 dark:text-slate-300"
            >
              Selected Gemini Model
            </label>
            <select
              id="gemini-model-select"
              value={activeModel}
              onChange={(e) =>
                onUpdateSettings({
                  geminiModel: e.target.value as GeminiModelId,
                })
              }
              className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
              <option value="gemini-4-hydrogen">
                gemini-4-hydrogen (Default — Search Grounding &amp; Reasoning)
              </option>
              <option value="gemini-3.1-flash-lite">
                gemini-3.1-flash-lite (Fast, High-Quota)
              </option>
            </select>
            <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
              Active model:{' '}
              <span className="font-mono-tabular font-medium text-slate-800 dark:text-slate-200">
                {geminiStatus.model || activeModel}
              </span>
            </p>
          </div>

          <div className="rounded-md border border-slate-200 bg-slate-50/70 p-3.5 dark:border-slate-700 dark:bg-slate-800/60">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-slate-600 dark:text-slate-400">
                Live API Status
              </span>
              {geminiStatus.status === 'connected' ? (
                <span className="inline-flex items-center gap-1 rounded bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Connected
                </span>
              ) : geminiStatus.status === 'testing' ? (
                <span className="inline-flex items-center gap-1 rounded bg-blue-50 px-2 py-0.5 text-xs font-semibold text-blue-800 dark:bg-blue-950/60 dark:text-blue-300">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Verifying...
                </span>
              ) : geminiStatus.status === 'error' ? (
                <span className="inline-flex items-center gap-1 rounded bg-rose-50 px-2 py-0.5 text-xs font-semibold text-rose-800 dark:bg-rose-950/60 dark:text-rose-300">
                  <AlertCircle className="h-3.5 w-3.5" />
                  Connection Error
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded bg-slate-200 px-2 py-0.5 text-xs font-semibold text-slate-700 dark:bg-slate-700 dark:text-slate-200">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  Not Tested
                </span>
              )}
            </div>

            <p
              className={`mt-2 text-xs leading-relaxed ${
                geminiStatus.status === 'error'
                  ? 'font-medium text-rose-800 dark:text-rose-300'
                  : geminiStatus.status === 'connected'
                    ? 'text-emerald-900 dark:text-emerald-300'
                    : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              {geminiStatus.message}
            </p>

            {geminiStatus.checkedAtPKT && (
              <p className="mt-1.5 font-mono-tabular text-[11px] text-slate-500 dark:text-slate-400">
                Last checked (PKT): {geminiStatus.checkedAtPKT}
                {geminiStatus.errorCode ? ` · Code: ${geminiStatus.errorCode}` : ''}
              </p>
            )}

            {geminiStatus.status === 'error' && (
              <p className="mt-1.5 text-[11px] text-slate-600 dark:text-slate-400">
                Update <span className="font-mono-tabular font-medium">GEMINI_API_KEY</span> in Google AI Studio{' '}
                <span className="font-medium">Settings → Secrets</span>, then click{' '}
                <span className="font-medium">Test Gemini Connection</span>.
              </p>
            )}
          </div>
        </div>
      </div>

      {/* Daily Limits & Safety */}
      <div className="rounded-lg border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
          Daily Limits & Safety Controls
        </h2>
        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Sender Signature Name
            </label>
            <input
              type="text"
              value={settings.senderName}
              onChange={(e) => onUpdateSettings({ senderName: e.target.value })}
              className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Agency / Company Name
            </label>
            <input
              type="text"
              value={settings.senderCompany}
              onChange={(e) => onUpdateSettings({ senderCompany: e.target.value })}
              className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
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
              className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 font-mono-tabular text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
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
              className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 font-mono-tabular text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Time Zone (Fixed Agency Standard)
            </label>
            <input
              type="text"
              readOnly
              value="Asia/Karachi (PKT, UTC+05:00)"
              className="mt-1 w-full rounded-md border border-slate-200 bg-slate-50 px-3 py-1.5 font-mono-tabular text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Random Delay Gap Between Approved Emails (Minutes)
            </label>
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] text-slate-500 dark:text-slate-400">Min</span>
                <input
                  type="number"
                  min={0}
                  max={120}
                  step={0.5}
                  aria-label="Minimum random delay in minutes"
                  value={settings.minDelayMinutes}
                  onChange={(e) => {
                    const parsed = Number(e.target.value);
                    const nextMin = Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
                    onUpdateSettings({
                      minDelayMinutes: nextMin,
                      maxDelayMinutes: Math.max(nextMin, settings.maxDelayMinutes),
                    });
                  }}
                  className="w-20 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 font-mono-tabular text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <span className="text-xs text-slate-500 dark:text-slate-400">to</span>
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] text-slate-500 dark:text-slate-400">Max</span>
                <input
                  type="number"
                  min={0}
                  max={180}
                  step={0.5}
                  aria-label="Maximum random delay in minutes"
                  value={settings.maxDelayMinutes}
                  onChange={(e) => {
                    const parsed = Number(e.target.value);
                    const nextMax = Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
                    onUpdateSettings({
                      maxDelayMinutes: Math.max(settings.minDelayMinutes, nextMax),
                    });
                  }}
                  className="w-20 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 font-mono-tabular text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">min</span>
            </div>
            <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
              Consecutive approved emails wait a random gap within this range before Gmail delivery.
            </p>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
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
              className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 font-mono-tabular text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Gmail Draft Name
            </label>
            <input
              type="text"
              value={settings.gmailDraftName}
              onChange={(e) => onUpdateSettings({ gmailDraftName: e.target.value })}
              className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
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
              className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 font-mono-tabular text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>
        </div>

        <div className="mt-5 flex flex-col gap-3 border-t border-slate-100 pt-4 text-xs text-slate-700 dark:border-slate-800 dark:text-slate-300">
          <div className="flex flex-wrap gap-6">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={settings.respectBusinessHours}
                onChange={(e) =>
                  onUpdateSettings({ respectBusinessHours: e.target.checked })
                }
                className="h-4 w-4 rounded border-slate-300 text-blue-700 dark:border-slate-600"
              />
              Display recipient country business hours status in Email Outreach
            </label>
            <label className="flex items-center gap-2 text-slate-600 dark:text-slate-400">
              <input
                type="checkbox"
                checked
                readOnly
                className="h-4 w-4 rounded border-slate-300 text-blue-700 dark:border-slate-600"
              />
              Require explicit user approval before any email enters the automatic Gmail sending queue (Always Enabled)
            </label>
          </div>
          <div className="flex items-start gap-2 rounded-md border border-blue-200 bg-blue-50/70 px-3.5 py-2.5 text-xs text-blue-950 dark:border-blue-800/80 dark:bg-blue-950/40 dark:text-blue-200">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-blue-700 dark:text-blue-400" />
            <span>
              <strong>Approval-Triggered Automatic Sending:</strong> Gemini never sends emails on its own. Only drafts where you explicitly click <strong>Approve</strong> are added to the automatic Gmail sending queue, spaced by a random {settings.minDelayMinutes}–{settings.maxDelayMinutes} minute gap between consecutive sends. Failed sends record their error and pause without automatic retries.
            </span>
          </div>
          {settings.outreachPaused && (
            <div>
              <button
                type="button"
                onClick={() =>
                  onUpdateSettings({ outreachPaused: false, pauseReason: '' })
                }
                className="rounded bg-emerald-700 px-3 py-1 font-medium text-white hover:bg-emerald-800"
              >
                Resume Paused Outreach
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Pricing Configuration */}
      <div className="rounded-lg border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <DollarSign className="h-4 w-4 text-blue-700 dark:text-blue-400" />
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Pricing Configuration
              </h2>
            </div>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Configure Stage 1 and Stage 2 negotiation percentages, minimum Stage 1 floor price, and Stage 2 increment. Applied to future manual and automated outreach without changing historical prices.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleRestorePricingDefaults}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Restore Defaults
            </button>
            <button
              type="button"
              onClick={handleSavePricing}
              className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap"
            >
              <Save className="h-3.5 w-3.5" />
              Save Pricing Settings
            </button>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 border-t border-slate-100 pt-4 dark:border-slate-800 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label
              htmlFor="stage1-percent-input"
              className="block text-xs font-medium text-slate-700 dark:text-slate-300"
            >
              Stage 1 Pricing Percentage (%)
            </label>
            <input
              id="stage1-percent-input"
              type="number"
              min={1}
              max={100}
              step={1}
              value={pricingDraft.stage1Percent}
              onChange={(e) => {
                setPricingFeedback('');
                setPricingDraft((prev) => ({
                  ...prev,
                  stage1Percent: Number(e.target.value),
                }));
              }}
              className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 font-mono-tabular text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>

          <div>
            <label
              htmlFor="stage2-percent-input"
              className="block text-xs font-medium text-slate-700 dark:text-slate-300"
            >
              Stage 2 Pricing Percentage (%)
            </label>
            <input
              id="stage2-percent-input"
              type="number"
              min={1}
              max={100}
              step={1}
              value={pricingDraft.stage2Percent}
              onChange={(e) => {
                setPricingFeedback('');
                setPricingDraft((prev) => ({
                  ...prev,
                  stage2Percent: Number(e.target.value),
                }));
              }}
              className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 font-mono-tabular text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>

          <div>
            <label
              htmlFor="stage1-min-price-input"
              className="block text-xs font-medium text-slate-700 dark:text-slate-300"
            >
              Minimum Stage 1 Price ($)
            </label>
            <input
              id="stage1-min-price-input"
              type="number"
              min={0}
              step={1}
              value={pricingDraft.stage1MinPrice}
              onChange={(e) => {
                setPricingFeedback('');
                setPricingDraft((prev) => ({
                  ...prev,
                  stage1MinPrice: Number(e.target.value),
                }));
              }}
              className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 font-mono-tabular text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>

          <div>
            <label
              htmlFor="stage2-increment-input"
              className="block text-xs font-medium text-slate-700 dark:text-slate-300"
            >
              Stage 2 Increment Below Minimum ($)
            </label>
            <input
              id="stage2-increment-input"
              type="number"
              min={0}
              step={1}
              value={pricingDraft.stage2Increment}
              onChange={(e) => {
                setPricingFeedback('');
                setPricingDraft((prev) => ({
                  ...prev,
                  stage2Increment: Number(e.target.value),
                }));
              }}
              className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 font-mono-tabular text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 rounded-md border border-slate-200 bg-slate-50/70 p-3.5 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-300 sm:grid-cols-2">
          <div>
            <p className="font-semibold text-slate-900 dark:text-slate-100">
              Low Quote Preview ($30 Publisher Quote)
            </p>
            <p className="mt-1">
              Stage 1 ({pricingDraft.stage1Percent}%):{' '}
              <span className="font-mono-tabular font-semibold text-blue-700 dark:text-blue-400">
                {previewLowStage1.formattedOffer}
              </span>
              {previewLowStage1.usedMinimumFloor ? ' (minimum floor applied)' : ''}
              {' · '}
              Stage 2:{' '}
              <span className="font-mono-tabular font-semibold text-slate-900 dark:text-slate-100">
                {previewLowStage2.formattedOffer}
              </span>
              {previewLowStage2.usedMinimumFloor
                ? ` (Stage 1 + $${pricingDraft.stage2Increment})`
                : ` (${pricingDraft.stage2Percent}%)`}
            </p>
          </div>
          <div>
            <p className="font-semibold text-slate-900 dark:text-slate-100">
              Standard Quote Preview ($100 Publisher Quote)
            </p>
            <p className="mt-1">
              Stage 1 ({pricingDraft.stage1Percent}%):{' '}
              <span className="font-mono-tabular font-semibold text-blue-700 dark:text-blue-400">
                {previewHighStage1.formattedOffer}
              </span>
              {' · '}
              Stage 2 ({pricingDraft.stage2Percent}%):{' '}
              <span className="font-mono-tabular font-semibold text-slate-900 dark:text-slate-100">
                {previewHighStage2.formattedOffer}
              </span>
            </p>
          </div>
        </div>

        {pricingFeedback && (
          <p className="mt-3 flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
            {pricingFeedback}
          </p>
        )}
      </div>

      {/* Email Templates */}
      <div className="rounded-lg border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <FileText className="h-4 w-4 text-blue-700 dark:text-blue-400" />
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Email Templates (English)
              </h2>
            </div>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Edit and save templates for each outreach stage. Changes apply only to future outgoing emails and never send emails automatically.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleRefreshSavedTemplates}
              className="inline-flex items-center gap-1.5 rounded-md border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-medium text-blue-800 hover:bg-blue-100 whitespace-nowrap dark:border-blue-800/80 dark:bg-blue-950/60 dark:text-blue-300 dark:hover:bg-blue-950"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh Templates
            </button>
            <button
              type="button"
              onClick={handleRestoreAllTemplates}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Restore All Defaults
            </button>
            <button
              type="button"
              onClick={handleSaveTemplates}
              className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap"
            >
              <Save className="h-3.5 w-3.5" />
              Save Email Templates
            </button>
          </div>
        </div>

        <p className="mt-3 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-600 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-400">
          Supported placeholders:{' '}
          <span className="font-mono-tabular text-slate-800 dark:text-slate-200">
            {'{{greetingName}}'}, {'{{websiteName}}'}, {'{{domain}}'}, {'{{offerPrice}}'}, {'{{dealPrice}}'}, {'{{quotedPrice}}'}, {'{{senderName}}'}, {'{{senderEmail}}'}
          </span>
        </p>

        {templatesFeedback && (
          <p className="mt-3 flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
            {templatesFeedback}
          </p>
        )}

        <div className="mt-4 space-y-5 border-t border-slate-100 pt-4 dark:border-slate-800">
          {/* 1. Stage 1 Email Template */}
          <div className="rounded-md border border-slate-200 p-4 dark:border-slate-800">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                  1. Stage 1 Email Template
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Uses {'{{offerPrice}}'} (Stage 1 calculated offer) and {'{{senderName}}'}.
                </p>
              </div>
              <button
                type="button"
                onClick={() => handleRestoreSingleTemplate('stage1')}
                className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                <RotateCcw className="h-3 w-3" />
                Restore Default
              </button>
            </div>
            <div className="mt-3 space-y-2.5">
              <div>
                <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
                  Subject (Fallback when thread subject is unavailable)
                </label>
                <input
                  type="text"
                  value={templatesDraft.stage1Subject}
                  onChange={(e) => {
                    setTemplatesFeedback('');
                    setTemplatesDraft((prev) => ({
                      ...prev,
                      stage1Subject: e.target.value,
                    }));
                  }}
                  className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
                  Body
                </label>
                <textarea
                  rows={6}
                  value={templatesDraft.stage1Body}
                  onChange={(e) => {
                    setTemplatesFeedback('');
                    setTemplatesDraft((prev) => ({
                      ...prev,
                      stage1Body: e.target.value,
                    }));
                  }}
                  className="mt-1 w-full rounded-md border border-slate-200 bg-white p-2.5 font-sans text-xs leading-relaxed text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
            </div>
          </div>

          {/* 2. Stage 2 Email Template */}
          <div className="rounded-md border border-slate-200 p-4 dark:border-slate-800">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                  2. Stage 2 Email Template
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Uses {'{{offerPrice}}'} (Stage 2 calculated offer) and {'{{senderName}}'}.
                </p>
              </div>
              <button
                type="button"
                onClick={() => handleRestoreSingleTemplate('stage2')}
                className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                <RotateCcw className="h-3 w-3" />
                Restore Default
              </button>
            </div>
            <div className="mt-3 space-y-2.5">
              <div>
                <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
                  Subject (Fallback when thread subject is unavailable)
                </label>
                <input
                  type="text"
                  value={templatesDraft.stage2Subject}
                  onChange={(e) => {
                    setTemplatesFeedback('');
                    setTemplatesDraft((prev) => ({
                      ...prev,
                      stage2Subject: e.target.value,
                    }));
                  }}
                  className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
                  Body
                </label>
                <textarea
                  rows={6}
                  value={templatesDraft.stage2Body}
                  onChange={(e) => {
                    setTemplatesFeedback('');
                    setTemplatesDraft((prev) => ({
                      ...prev,
                      stage2Body: e.target.value,
                    }));
                  }}
                  className="mt-1 w-full rounded-md border border-slate-200 bg-white p-2.5 font-sans text-xs leading-relaxed text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
            </div>
          </div>

          {/* 3. Stage 3 Email Template */}
          <div className="rounded-md border border-slate-200 p-4 dark:border-slate-800">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                  3. Stage 3 Email Template
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Requests the publisher&apos;s best discounted rate using {'{{senderName}}'}.
                </p>
              </div>
              <button
                type="button"
                onClick={() => handleRestoreSingleTemplate('stage3')}
                className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                <RotateCcw className="h-3 w-3" />
                Restore Default
              </button>
            </div>
            <div className="mt-3 space-y-2.5">
              <div>
                <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
                  Subject (Fallback when thread subject is unavailable)
                </label>
                <input
                  type="text"
                  value={templatesDraft.stage3Subject}
                  onChange={(e) => {
                    setTemplatesFeedback('');
                    setTemplatesDraft((prev) => ({
                      ...prev,
                      stage3Subject: e.target.value,
                    }));
                  }}
                  className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
                  Body
                </label>
                <textarea
                  rows={5}
                  value={templatesDraft.stage3Body}
                  onChange={(e) => {
                    setTemplatesFeedback('');
                    setTemplatesDraft((prev) => ({
                      ...prev,
                      stage3Body: e.target.value,
                    }));
                  }}
                  className="mt-1 w-full rounded-md border border-slate-200 bg-white p-2.5 font-sans text-xs leading-relaxed text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
            </div>
          </div>

          {/* 4. Confirmation Message Template */}
          <div className="rounded-md border border-slate-200 p-4 dark:border-slate-800">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                  4. Confirmation Message Template
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Uses {'{{dealPrice}}'}, {'{{domain}}'}, {'{{websiteName}}'}, and {'{{senderName}}'}.
                </p>
              </div>
              <button
                type="button"
                onClick={() => handleRestoreSingleTemplate('confirmation')}
                className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                <RotateCcw className="h-3 w-3" />
                Restore Default
              </button>
            </div>
            <div className="mt-3 space-y-2.5">
              <div>
                <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
                  Subject (Fallback when thread subject is unavailable)
                </label>
                <input
                  type="text"
                  value={templatesDraft.dealConfirmationSubject}
                  onChange={(e) => {
                    setTemplatesFeedback('');
                    setTemplatesDraft((prev) => ({
                      ...prev,
                      dealConfirmationSubject: e.target.value,
                    }));
                  }}
                  className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
                  Body
                </label>
                <textarea
                  rows={7}
                  value={templatesDraft.dealConfirmationBody}
                  onChange={(e) => {
                    setTemplatesFeedback('');
                    setTemplatesDraft((prev) => ({
                      ...prev,
                      dealConfirmationBody: e.target.value,
                    }));
                  }}
                  className="mt-1 w-full rounded-md border border-slate-200 bg-white p-2.5 font-sans text-xs leading-relaxed text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
            </div>
          </div>

          {/* 5. Initial Outreach Email Template */}
          <div className="rounded-md border border-slate-200 p-4 dark:border-slate-800">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                  5. Initial Outreach Email Template (English)
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Uses {'{{greetingName}}'} (Website Name or generic fallback), {'{{domain}}'}, {'{{category}}'}, {'{{senderName}}'}, and {'{{senderEmail}}'}.
                </p>
              </div>
              <button
                type="button"
                onClick={() => handleRestoreSingleTemplate('initial')}
                className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                <RotateCcw className="h-3 w-3" />
                Restore Default
              </button>
            </div>
            <div className="mt-3 space-y-2.5">
              <div>
                <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
                  Subject
                </label>
                <input
                  type="text"
                  value={templatesDraft.englishSubject}
                  onChange={(e) => {
                    setTemplatesFeedback('');
                    setTemplatesDraft((prev) => ({
                      ...prev,
                      englishSubject: e.target.value,
                    }));
                  }}
                  className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
                  Body
                </label>
                <textarea
                  rows={8}
                  value={templatesDraft.englishBody}
                  onChange={(e) => {
                    setTemplatesFeedback('');
                    setTemplatesDraft((prev) => ({
                      ...prev,
                      englishBody: e.target.value,
                    }));
                  }}
                  className="mt-1 w-full rounded-md border border-slate-200 bg-white p-2.5 font-sans text-xs leading-relaxed text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              onClick={handleSaveTemplates}
              className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap"
            >
              <Save className="h-3.5 w-3.5" />
              Save Email Templates
            </button>
          </div>
        </div>
      </div>

      {/* Google Sheet Tabs Configuration */}
      <div className="rounded-lg border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Google Sheet Source of Truth
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Maintains <span className="font-medium text-slate-700 dark:text-slate-300">Outreach Master</span> and <span className="font-medium text-slate-700 dark:text-slate-300">Final Results</span> inside spreadsheet {sheetConfig.spreadsheetId || '(none connected)'}.
            </p>
            {sheetConfig.spreadsheetId && (
              <p
                className={`mt-1 text-xs font-medium ${
                  sheetConfig.lastSyncStatus === 'error'
                    ? 'text-rose-700 dark:text-rose-400'
                    : sheetConfig.lastSyncStatus === 'syncing'
                      ? 'text-blue-700 dark:text-blue-400'
                      : 'text-emerald-700 dark:text-emerald-400'
                }`}
              >
                {sheetConfig.lastSyncStatus === 'error'
                  ? `Sync Error: ${sheetConfig.lastSyncError || 'Failed to sync'}`
                  : sheetConfig.lastSyncStatus === 'syncing'
                    ? 'Synchronizing...'
                    : sheetConfig.lastSyncedPKT
                      ? `Last Synced: ${sheetConfig.lastSyncedPKT}`
                      : 'Connected'}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onOpenImport}
            className="rounded-md border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            Change / Connect Sheet
          </button>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Working Master Tab
            </label>
            <input
              type="text"
              value={sheetConfig.workingTabName}
              onChange={(e) =>
                onUpdateSheetConfig({ workingTabName: e.target.value })
              }
              className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Original Data Tab (Protected)
            </label>
            <input
              type="text"
              value={sheetConfig.originalDataTabName}
              onChange={(e) =>
                onUpdateSheetConfig({ originalDataTabName: e.target.value })
              }
              className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Final Results Tab (Preserved)
            </label>
            <input
              type="text"
              value={sheetConfig.finalResultsTabName}
              onChange={(e) =>
                onUpdateSheetConfig({ finalResultsTabName: e.target.value })
              }
              className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Final Report Tab
            </label>
            <input
              type="text"
              value={sheetConfig.finalReportTabName}
              onChange={(e) =>
                onUpdateSheetConfig({ finalReportTabName: e.target.value })
              }
              className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Activity Log Tab
            </label>
            <input
              type="text"
              value={sheetConfig.activityLogTabName}
              onChange={(e) =>
                onUpdateSheetConfig({ activityLogTabName: e.target.value })
              }
              className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>
        </div>
      </div>

      {/* Compliance & Daily Workflow Reference */}
      <div className="rounded-lg border border-slate-200 bg-white p-6 text-xs leading-relaxed text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
        <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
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
            See <span className="font-mono-tabular font-medium text-slate-800 dark:text-slate-200">SETUP_GUIDE.md</span> and <span className="font-mono-tabular font-medium text-slate-800 dark:text-slate-200">README.md</span> in the project root for full Google Workspace credential and daily capacity instructions.
          </li>
        </ul>
      </div>
    </div>
  );
};
