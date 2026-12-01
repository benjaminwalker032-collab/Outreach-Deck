import React, { useState } from 'react';
import { Check, Play, RefreshCw, Square } from 'lucide-react';
import type { OutreachSettings, WebsiteRow } from '../shared/types.ts';

interface ResearchQueueViewProps {
  sites: WebsiteRow[];
  settings: OutreachSettings;
  isResearching: boolean;
  researchProgress: { current: number; total: number; currentDomain: string };
  researchedToday: number;
  onRunBatch: () => void;
  onStopBatch: () => void;
  onResearchSingle: (site: WebsiteRow) => void;
  onManualResolve: (siteId: string, email: string, country: string, category: string) => void;
}

export const ResearchQueueView: React.FC<ResearchQueueViewProps> = ({
  sites,
  settings,
  isResearching,
  researchProgress,
  researchedToday,
  onRunBatch,
  onStopBatch,
  onResearchSingle,
  onManualResolve,
}) => {
  const [subTab, setSubTab] = useState<'pending' | 'manual' | 'inaccessible' | 'completed'>(
    'pending'
  );
  const [manualEdits, setManualEdits] = useState<
    Record<string, { email: string; country: string; category: string }>
  >({});

  const pendingSites = sites.filter((s) => s.researchStatus === 'Pending');
  const manualSites = sites.filter((s) => s.researchStatus === 'Needs Manual Research');
  const inaccessibleSites = sites.filter(
    (s) => s.researchStatus === 'Website Inaccessible'
  );
  const completedSites = sites.filter((s) => s.researchStatus === 'Researched');

  const activeList =
    subTab === 'pending'
      ? pendingSites
      : subTab === 'manual'
        ? manualSites
        : subTab === 'inaccessible'
          ? inaccessibleSites
          : completedSites;

  return (
    <div className="space-y-6">
      {/* Control Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-slate-200 bg-white p-5">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Live Website Research Queue
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
            Inspects homepage, About, Contact, Advertise, Write for Us, and Legal pages. Today (PKT):{' '}
            <span className="font-mono-tabular font-medium text-slate-800">
              {researchedToday}/{settings.dailyResearchLimit}
            </span>
          </p>
        </div>

        <div className="flex items-center gap-3">
          {isResearching ? (
            <button
              type="button"
              onClick={onStopBatch}
              className="inline-flex items-center gap-2 rounded-md bg-rose-700 px-4 py-2 text-sm font-medium text-white hover:bg-rose-800 whitespace-nowrap"
            >
              <Square className="h-4 w-4" />
              Stop Batch
            </button>
          ) : (
            <button
              type="button"
              onClick={onRunBatch}
              disabled={pendingSites.length === 0}
              className="inline-flex items-center gap-2 rounded-md bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
            >
              <Play className="h-4 w-4" />
              {settings.supervisedTestMode
                ? `Run Test Research (First ${settings.supervisedBatchSize})`
                : `Research Pending Sites (${Math.min(
                    pendingSites.length,
                    Math.max(0, settings.dailyResearchLimit - researchedToday)
                  )})`}
            </button>
          )}
        </div>
      </div>

      {isResearching && (
        <div className="rounded-lg border border-blue-200 bg-blue-50 px-5 py-4">
          <div className="flex items-center justify-between text-xs font-medium text-blue-900">
            <span>Researching {researchProgress.currentDomain}...</span>
            <span className="font-mono-tabular">
              {researchProgress.current} / {researchProgress.total}
            </span>
          </div>
          <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-blue-200">
            <div
              className="h-full bg-blue-700 transition-all"
              style={{
                width: `${
                  researchProgress.total > 0
                    ? Math.round((researchProgress.current / researchProgress.total) * 100)
                    : 0
                }%`,
              }}
            />
          </div>
        </div>
      )}

      {/* Sub-navigation tabs */}
      <div className="flex flex-wrap gap-1 rounded-lg border border-slate-200 bg-white p-1.5">
        <button
          type="button"
          onClick={() => setSubTab('pending')}
          className={`rounded-md px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
            subTab === 'pending'
              ? 'bg-slate-900 text-white'
              : 'text-slate-600 hover:bg-slate-100'
          }`}
        >
          Pending ({pendingSites.length})
        </button>
        <button
          type="button"
          onClick={() => setSubTab('manual')}
          className={`rounded-md px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
            subTab === 'manual'
              ? 'bg-slate-900 text-white'
              : 'text-slate-600 hover:bg-slate-100'
          }`}
        >
          Needs Manual Research ({manualSites.length})
        </button>
        <button
          type="button"
          onClick={() => setSubTab('inaccessible')}
          className={`rounded-md px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
            subTab === 'inaccessible'
              ? 'bg-slate-900 text-white'
              : 'text-slate-600 hover:bg-slate-100'
          }`}
        >
          Website Inaccessible ({inaccessibleSites.length})
        </button>
        <button
          type="button"
          onClick={() => setSubTab('completed')}
          className={`rounded-md px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
            subTab === 'completed'
              ? 'bg-slate-900 text-white'
              : 'text-slate-600 hover:bg-slate-100'
          }`}
        >
          Researched ({completedSites.length})
        </button>
      </div>

      {/* Queue List */}
      <div className="rounded-lg border border-slate-200 bg-white">
        {activeList.length === 0 ? (
          <div className="px-6 py-12 text-center text-xs text-slate-500">
            No websites in this queue.
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {activeList.map((site) => {
              const draftEdit = manualEdits[site.id] || {
                email: site.contactEmail === 'Not Found' ? '' : site.contactEmail,
                country: site.country === 'Unknown' ? '' : site.country,
                category: site.category === 'Unknown' ? '' : site.category,
              };

              return (
                <div
                  key={site.id}
                  className="flex flex-col gap-3 px-6 py-4 lg:flex-row lg:items-center lg:justify-between"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="font-mono-tabular text-xs text-slate-400">
                        #{site.no}
                      </span>
                      <a
                        href={site.websiteUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-semibold text-slate-900 hover:text-blue-700 hover:underline"
                      >
                        {site.domainName}
                      </a>
                      <span className="text-xs text-slate-400">·</span>
                      <span className="text-xs text-slate-600">{site.country}</span>
                      <span className="text-xs text-slate-400">·</span>
                      <span className="text-xs text-slate-600">{site.category}</span>
                      <span className="text-xs text-slate-400">·</span>
                      <span className="text-xs font-medium text-slate-700">
                        {site.fitScore}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-slate-500">
                      {site.remarks || site.websiteUrl}
                    </p>
                    {site.secondaryEmails && (
                      <p className="mt-1 font-mono-tabular text-xs text-slate-500">
                        Other emails found: {site.secondaryEmails}
                      </p>
                    )}
                  </div>

                  {subTab === 'manual' ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="email"
                        placeholder="Verified contact email"
                        value={draftEdit.email}
                        onChange={(e) =>
                          setManualEdits({
                            ...manualEdits,
                            [site.id]: { ...draftEdit, email: e.target.value },
                          })
                        }
                        className="rounded-md border border-slate-200 px-2.5 py-1.5 font-mono-tabular text-xs"
                      />
                      <input
                        type="text"
                        placeholder="Country"
                        value={draftEdit.country}
                        onChange={(e) =>
                          setManualEdits({
                            ...manualEdits,
                            [site.id]: { ...draftEdit, country: e.target.value },
                          })
                        }
                        className="w-28 rounded-md border border-slate-200 px-2.5 py-1.5 text-xs"
                      />
                      <input
                        type="text"
                        placeholder="Category"
                        value={draftEdit.category}
                        onChange={(e) =>
                          setManualEdits({
                            ...manualEdits,
                            [site.id]: { ...draftEdit, category: e.target.value },
                          })
                        }
                        className="w-32 rounded-md border border-slate-200 px-2.5 py-1.5 text-xs"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          onManualResolve(
                            site.id,
                            draftEdit.email.trim() || 'Not Found',
                            draftEdit.country.trim() || 'Unknown',
                            draftEdit.category.trim() || 'Unknown'
                          )
                        }
                        className="inline-flex items-center gap-1 rounded-md bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-800 whitespace-nowrap"
                      >
                        <Check className="h-3.5 w-3.5" />
                        Save
                      </button>
                      <button
                        type="button"
                        disabled={isResearching}
                        onClick={() => onResearchSingle(site)}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        Retry
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-3 shrink-0">
                      <span className="font-mono-tabular text-xs text-slate-700">
                        {site.contactEmail || 'Pending'}
                      </span>
                      <button
                        type="button"
                        disabled={isResearching}
                        onClick={() => onResearchSingle(site)}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        Research Now
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
