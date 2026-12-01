import React, { useMemo, useState } from 'react';
import { Check, Play, RefreshCw, Search, Square, X } from 'lucide-react';
import type { OutreachSettings, WebsiteRow } from '../shared/types.ts';

interface ResearchQueueViewProps {
  sites: WebsiteRow[];
  settings: OutreachSettings;
  isResearching: boolean;
  hasCompletedInitialResearch: boolean;
  researchProgress: { current: number; total: number; currentDomain: string };
  researchedToday: number;
  onResearchAll: () => void;
  onStopBatch: () => void;
  onResearchSingle: (site: WebsiteRow) => void;
  onManualResolve: (siteId: string, email: string, country: string, category: string) => void;
}

export const ResearchQueueView: React.FC<ResearchQueueViewProps> = ({
  sites,
  settings,
  isResearching,
  hasCompletedInitialResearch,
  researchProgress,
  researchedToday,
  onResearchAll,
  onStopBatch,
  onResearchSingle,
  onManualResolve,
}) => {
  const [subTab, setSubTab] = useState<'pending' | 'failed' | 'manual' | 'inaccessible' | 'completed'>(
    'pending'
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [fitFilter, setFitFilter] = useState('ALL');
  const [manualEdits, setManualEdits] = useState<
    Record<string, { email: string; country: string; category: string }>
  >({});

  const pendingSites = sites.filter((s) => s.researchStatus === 'Pending');
  const failedSites = sites.filter((s) => s.researchStatus === 'Failed');
  const manualSites = sites.filter((s) => s.researchStatus === 'Needs Manual Research');
  const inaccessibleSites = sites.filter(
    (s) => s.researchStatus === 'Website Inaccessible'
  );
  const completedSites = sites.filter((s) => s.researchStatus === 'Researched');
  const unresearchedSites = sites.filter((s) => s.researchStatus !== 'Researched');

  const baseList =
    subTab === 'pending'
      ? pendingSites
      : subTab === 'failed'
        ? failedSites
        : subTab === 'manual'
          ? manualSites
          : subTab === 'inaccessible'
            ? inaccessibleSites
            : completedSites;

  const activeList = useMemo(() => {
    const terms = searchQuery
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    return baseList.filter((s) => {
      if (fitFilter !== 'ALL' && s.fitScore !== fitFilter) return false;
      if (terms.length === 0) return true;
      const hay = `${s.domainName} ${s.websiteUrl} ${s.country} ${s.category} ${s.contactEmail} ${s.secondaryEmails} ${s.remarks} ${s.fitScore}`.toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }, [baseList, searchQuery, fitFilter]);

  const eligibleToResearch = Math.min(
    unresearchedSites.length,
    Math.max(0, settings.dailyResearchLimit - researchedToday)
  );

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
            {sites.length > 0 && (
              <>
                {' '}· Completed:{' '}
                <span className="font-mono-tabular font-medium text-emerald-700">
                  {completedSites.length}/{sites.length}
                </span>
                {' '}· Unresearched:{' '}
                <span className="font-mono-tabular font-medium text-amber-700">
                  {unresearchedSites.length}
                </span>
              </>
            )}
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
              Stop Research
            </button>
          ) : (
            <button
              type="button"
              onClick={onResearchAll}
              disabled={sites.length === 0}
              className="inline-flex items-center gap-2 rounded-md bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
            >
              {hasCompletedInitialResearch ? (
                <RefreshCw className="h-4 w-4" />
              ) : (
                <Play className="h-4 w-4" />
              )}
              {hasCompletedInitialResearch
                ? eligibleToResearch > 0
                  ? `Again Research (${eligibleToResearch})`
                  : 'Again Research'
                : eligibleToResearch > 0
                  ? `Research All (${eligibleToResearch})`
                  : 'Research All'}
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

      {/* Sub-navigation tabs & search */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white p-2">
        <div className="flex flex-wrap gap-1">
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
            onClick={() => setSubTab('failed')}
            className={`rounded-md px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
              subTab === 'failed'
                ? 'bg-slate-900 text-white'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            Failed ({failedSites.length})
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

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter results..."
              className="w-48 rounded-md border border-slate-200 py-1.5 pl-8 pr-7 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2 top-2 text-slate-400 hover:text-slate-700"
                aria-label="Clear search"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          <select
            value={fitFilter}
            onChange={(e) => setFitFilter(e.target.value)}
            aria-label="Filter by fit score"
            className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800"
          >
            <option value="ALL">All Fit Scores</option>
            <option value="High-Fit">High-Fit</option>
            <option value="Medium-Fit">Medium-Fit</option>
            <option value="Low-Fit">Low-Fit</option>
            <option value="Unscored">Unscored</option>
          </select>
        </div>
      </div>

      {/* Queue List */}
      <div className="rounded-lg border border-slate-200 bg-white">
        {activeList.length === 0 ? (
          <div className="px-6 py-12 text-center text-xs text-slate-500">
            {baseList.length === 0
              ? 'No websites in this queue.'
              : 'No websites match your current search/filter.'}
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
