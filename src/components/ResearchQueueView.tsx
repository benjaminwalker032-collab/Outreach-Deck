import React, { useMemo, useState } from 'react';
import { ExternalLink, Mail, Play, RefreshCw, Search, Sparkles, Square, X } from 'lucide-react';
import {
  formatCategoriesString,
  getSiteCategories,
  isIncompleteResearch,
  isResearchCompleted,
  mergeCategories,
  siteMatchesCategoryFilter,
  siteMatchesSearchQuery,
} from '../shared/researchCategories.ts';
import { isValidOutreachEmail } from '../shared/urlUtils.ts';
import type { OutreachSettings, WebsiteRow } from '../shared/types.ts';
import {
  CategoryTagEditor,
  CategoryTags,
  MultiCategoryFilter,
} from './CategoryControls.tsx';

interface ResearchQueueViewProps {
  sites: WebsiteRow[];
  settings: OutreachSettings;
  isResearching: boolean;
  hasCompletedInitialResearch: boolean;
  researchProgress: { current: number; total: number; currentDomain: string };
  researchedToday: number;
  onResearchAll: () => void;
  onAiOverviewCategoriesAll: () => void;
  onFindMissingEmailsAll: () => void;
  onStopBatch: () => void;
  onResearchSingle: (site: WebsiteRow) => void;
  onDetectAiOverviewCategoriesSingle: (
    site: WebsiteRow
  ) => Promise<WebsiteRow | null> | void;
  onUpdateSite: (siteId: string, patch: Partial<WebsiteRow>) => void;
}

export const ResearchQueueView: React.FC<ResearchQueueViewProps> = ({
  sites,
  settings,
  isResearching,
  hasCompletedInitialResearch,
  researchProgress,
  researchedToday,
  onResearchAll,
  onAiOverviewCategoriesAll,
  onFindMissingEmailsAll,
  onStopBatch,
  onResearchSingle,
  onDetectAiOverviewCategoriesSingle,
  onUpdateSite,
}) => {
  const [subTab, setSubTab] = useState<
    'all' | 'pending' | 'in_progress' | 'completed' | 'incomplete' | 'failed'
  >('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategories, setSelectedCategories] = useState<string[]>([]);
  const [categoryMatchMode, setCategoryMatchMode] = useState<'any' | 'all'>('any');
  const [countryFilter, setCountryFilter] = useState('ALL');
  const [editingCategoriesSite, setEditingCategoriesSite] = useState<WebsiteRow | null>(null);
  const [draftCategories, setDraftCategories] = useState<string[]>([]);
  const [detectingModalCategories, setDetectingModalCategories] = useState(false);

  const pendingSites = sites.filter((s) => s.researchStatus === 'Pending');
  const inProgressSites = sites.filter((s) => s.researchStatus === 'In Progress');
  const failedSites = sites.filter(
    (s) =>
      s.researchStatus === 'Failed' ||
      s.researchStatus === 'Website Inaccessible' ||
      s.researchStatus === 'Needs Manual Research'
  );
  const completedSites = sites.filter(
    (s) => isResearchCompleted(s.researchStatus) && !isIncompleteResearch(s)
  );
  const incompleteSites = sites.filter(
    (s) => isResearchCompleted(s.researchStatus) && isIncompleteResearch(s)
  );
  const actionableSites = sites.filter((s) => isIncompleteResearch(s));
  const aiOverviewPendingCount = sites.filter(
    (s) => getSiteCategories(s).length === 0 || s.categorySource !== 'google-ai-overview'
  ).length;
  const missingEmailCount = sites.filter(
    (s) => !isValidOutreachEmail(s.contactEmail).valid
  ).length;

  const uniqueCountries = useMemo(() => {
    const set = new Set<string>();
    for (const s of sites) {
      if (s.country) set.add(s.country);
    }
    return Array.from(set).sort();
  }, [sites]);

  const baseList =
    subTab === 'pending'
      ? pendingSites
      : subTab === 'in_progress'
        ? inProgressSites
        : subTab === 'completed'
          ? completedSites
          : subTab === 'incomplete'
            ? incompleteSites
            : subTab === 'failed'
              ? failedSites
              : sites;

  const activeList = useMemo(() => {
    return baseList.filter((s) => {
      if (countryFilter !== 'ALL' && s.country !== countryFilter) return false;
      if (!siteMatchesCategoryFilter(s, selectedCategories, categoryMatchMode)) {
        return false;
      }
      if (!siteMatchesSearchQuery(s, searchQuery)) return false;
      return true;
    });
  }, [baseList, searchQuery, selectedCategories, categoryMatchMode, countryFilter]);

  const eligibleToResearch = Math.min(
    actionableSites.length,
    Math.max(0, settings.dailyResearchLimit - researchedToday)
  );

  const getStatusDisplay = (site: WebsiteRow) => {
    if (site.researchStatus === 'In Progress') {
      return { label: 'In Progress', cls: 'text-blue-700 dark:text-blue-400' };
    }
    if (
      site.researchStatus === 'Failed' ||
      site.researchStatus === 'Website Inaccessible' ||
      site.researchStatus === 'Needs Manual Research'
    ) {
      return { label: 'Failed', cls: 'text-rose-700 dark:text-rose-400' };
    }
    if (isResearchCompleted(site.researchStatus)) {
      return { label: 'Completed', cls: 'text-emerald-700 dark:text-emerald-400' };
    }
    return { label: 'Pending', cls: 'text-slate-600 dark:text-slate-400' };
  };

  return (
    <div className="space-y-6">
      {/* Control Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <div>
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Gemini Website Research Queue
          </h2>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            Researches official Domain Name, Country Name, Categories, and Contact Email using website inspection and Google Gemini Search Grounding. Today (PKT):{' '}
            <span className="font-mono-tabular font-medium text-slate-800 dark:text-slate-200">
              {researchedToday}/{settings.dailyResearchLimit}
            </span>
            {sites.length > 0 && (
              <>
                {' '}· Completed:{' '}
                <span className="font-mono-tabular font-medium text-emerald-700 dark:text-emerald-400">
                  {completedSites.length}/{sites.length}
                </span>
                {' '}· Needs Research / Again:{' '}
                <span className="font-mono-tabular font-medium text-amber-700 dark:text-amber-400">
                  {actionableSites.length}
                </span>
              </>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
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
            <>
              {missingEmailCount > 0 && (
                <button
                  type="button"
                  onClick={onFindMissingEmailsAll}
                  disabled={sites.length === 0}
                  title="Search and add contact emails for websites missing an email address"
                  className="inline-flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-sm font-medium text-emerald-800 hover:bg-emerald-100 disabled:opacity-50 dark:border-emerald-800/80 dark:bg-emerald-950/50 dark:text-emerald-300 dark:hover:bg-emerald-900/50 whitespace-nowrap"
                >
                  <Mail className="h-4 w-4" />
                  Find Emails ({missingEmailCount})
                </button>
              )}
              <button
                type="button"
                onClick={onAiOverviewCategoriesAll}
                disabled={sites.length === 0}
                title="Detect and merge website categories via Google AI Overview Search Grounding"
                className="inline-flex items-center gap-2 rounded-md border border-blue-200 bg-blue-50 px-3.5 py-2 text-sm font-medium text-blue-800 hover:bg-blue-100 disabled:opacity-50 dark:border-blue-800/80 dark:bg-blue-950/50 dark:text-blue-300 dark:hover:bg-blue-900/50 whitespace-nowrap"
              >
                <Sparkles className="h-4 w-4" />
                {aiOverviewPendingCount > 0
                  ? `AI Overview Categories (${aiOverviewPendingCount})`
                  : 'AI Overview Categories'}
              </button>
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
            </>
          )}
        </div>
      </div>

      {isResearching && (
        <div className="rounded-lg border border-blue-200 bg-blue-50 px-5 py-4 dark:border-blue-800/80 dark:bg-blue-950/50">
          <div className="flex items-center justify-between text-xs font-medium text-blue-900 dark:text-blue-200">
            <span>Researching {researchProgress.currentDomain} via Gemini Search Grounding...</span>
            <span className="font-mono-tabular">
              {researchProgress.current} / {researchProgress.total}
            </span>
          </div>
          <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-blue-200 dark:bg-blue-950">
            <div
              className="h-full bg-blue-700 transition-all dark:bg-blue-500"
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
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white p-2 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap gap-1">
          <button
            type="button"
            onClick={() => setSubTab('all')}
            className={`rounded-md px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
              subTab === 'all'
                ? 'bg-slate-900 text-white dark:bg-blue-600 dark:text-white'
                : 'text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200'
            }`}
          >
            All ({sites.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('pending')}
            className={`rounded-md px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
              subTab === 'pending'
                ? 'bg-slate-900 text-white dark:bg-blue-600 dark:text-white'
                : 'text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200'
            }`}
          >
            Pending ({pendingSites.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('in_progress')}
            className={`rounded-md px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
              subTab === 'in_progress'
                ? 'bg-slate-900 text-white dark:bg-blue-600 dark:text-white'
                : 'text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200'
            }`}
          >
            In Progress ({inProgressSites.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('completed')}
            className={`rounded-md px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
              subTab === 'completed'
                ? 'bg-slate-900 text-white dark:bg-blue-600 dark:text-white'
                : 'text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200'
            }`}
          >
            Completed ({completedSites.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('incomplete')}
            className={`rounded-md px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
              subTab === 'incomplete'
                ? 'bg-slate-900 text-white dark:bg-blue-600 dark:text-white'
                : 'text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200'
            }`}
          >
            Incomplete / Unknown ({incompleteSites.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('failed')}
            className={`rounded-md px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
              subTab === 'failed'
                ? 'bg-slate-900 text-white dark:bg-blue-600 dark:text-white'
                : 'text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200'
            }`}
          >
            Failed ({failedSites.length})
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400 dark:text-slate-500" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search domain, country, email, or categories..."
              className="w-64 rounded-md border border-slate-200 bg-white py-1.5 pl-8 pr-7 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-blue-500"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2 top-2 text-slate-400 hover:text-slate-700 dark:text-slate-500 dark:hover:text-slate-300"
                aria-label="Clear search"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          <select
            value={countryFilter}
            onChange={(e) => setCountryFilter(e.target.value)}
            aria-label="Filter by country"
            className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
          >
            <option value="ALL">All Countries</option>
            {uniqueCountries.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <MultiCategoryFilter
            sites={sites}
            selectedCategories={selectedCategories}
            matchMode={categoryMatchMode}
            onChangeSelected={setSelectedCategories}
            onChangeMatchMode={setCategoryMatchMode}
          />
        </div>
      </div>

      {/* 3-Field Research Output Table */}
      <div className="overflow-hidden rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        {activeList.length === 0 ? (
          <div className="px-6 py-12 text-center text-xs text-slate-500 dark:text-slate-400">
            {baseList.length === 0
              ? 'No websites in this view.'
              : 'No websites match your current search/filter.'}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-800 dark:bg-slate-800/60 dark:text-slate-400">
                  <th className="px-4 py-3 font-medium">No.</th>
                  <th className="px-4 py-3 font-medium">Domain Name</th>
                  <th className="px-4 py-3 font-medium">Country Name</th>
                  <th className="px-4 py-3 font-medium">Categories</th>
                  <th className="px-4 py-3 font-medium">Contact Email</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium">AI Overview &amp; Evidence</th>
                  <th className="px-4 py-3 text-right font-medium">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {activeList.map((site) => {
                  const status = getStatusDisplay(site);
                  const needsAgain = isIncompleteResearch(site);
                  const sourceBadge =
                    site.categorySource === 'google-ai-overview'
                      ? {
                          label: 'Google AI Overview',
                          cls: 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800/80 dark:bg-emerald-950/50 dark:text-emerald-300',
                        }
                      : site.categorySource === 'url-context'
                        ? {
                            label: 'URL Context',
                            cls: 'border-indigo-200 bg-indigo-50 text-indigo-800 dark:border-indigo-800/80 dark:bg-indigo-950/50 dark:text-indigo-300',
                          }
                        : site.categorySource === 'page-inspection'
                          ? {
                              label: 'Direct Inspection',
                              cls: 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800/80 dark:bg-amber-950/50 dark:text-amber-300',
                            }
                          : null;
                  return (
                    <tr key={site.id} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40">
                      <td className="px-4 py-3 font-mono-tabular text-slate-400 dark:text-slate-500">
                        #{site.no}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-1.5">
                          <span className="font-semibold text-slate-900 dark:text-slate-100">
                            {site.domainName}
                          </span>
                          <a
                            href={site.websiteUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-slate-400 hover:text-blue-700 dark:text-slate-500 dark:hover:text-blue-400"
                            aria-label={`Visit ${site.domainName}`}
                          >
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        </div>
                        {site.siteName &&
                          site.siteName.toLowerCase() !== site.domainName.toLowerCase() && (
                            <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                              {site.siteName}
                            </p>
                          )}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={
                            site.country && site.country !== 'Unknown'
                              ? 'font-medium text-slate-800 dark:text-slate-200'
                              : 'text-amber-700 dark:text-amber-400'
                          }
                        >
                          {site.country || 'Unknown'}
                        </span>
                      </td>
                      <td className="max-w-xs px-4 py-3">
                        <CategoryTags
                          site={site}
                          onEditClick={() => {
                            setEditingCategoriesSite(site);
                            setDraftCategories(getSiteCategories(site));
                          }}
                        />
                      </td>
                      <td className="px-4 py-3">
                        {isValidOutreachEmail(site.contactEmail).valid ? (
                          <div>
                            <span
                              className="font-mono-tabular font-medium text-emerald-800 dark:text-emerald-400"
                              title={
                                site.secondaryEmails
                                  ? `Secondary: ${site.secondaryEmails}`
                                  : site.contactEmail
                              }
                            >
                              {site.contactEmail}
                            </span>
                            {site.secondaryEmails && (
                              <p
                                className="mt-0.5 max-w-[180px] truncate font-mono-tabular text-[11px] text-slate-400 dark:text-slate-500"
                                title={site.secondaryEmails}
                              >
                                +{site.secondaryEmails.split(',').filter(Boolean).length} more:{' '}
                                {site.secondaryEmails}
                              </p>
                            )}
                          </div>
                        ) : (
                          <span className="text-slate-400 dark:text-slate-500">
                            {site.contactEmail || 'Not Found'}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span className={`font-medium ${status.cls}`}>
                          {status.label}
                        </span>
                      </td>
                      <td className="max-w-md px-4 py-3 text-slate-600 dark:text-slate-400">
                        {(sourceBadge || (site.fitScore && site.fitScore !== 'Unscored')) && (
                          <div className="mb-1 flex flex-wrap items-center gap-1.5">
                            {sourceBadge && (
                              <span
                                className={`inline-block rounded border px-1.5 py-0.5 text-[10px] font-medium ${sourceBadge.cls}`}
                              >
                                {sourceBadge.label}
                              </span>
                            )}
                            {site.fitScore && site.fitScore !== 'Unscored' && (
                              <span
                                className={`inline-block rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                                  site.fitScore === 'High-Fit'
                                    ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800/80 dark:bg-emerald-950/50 dark:text-emerald-300'
                                    : site.fitScore === 'Medium-Fit'
                                      ? 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800/80 dark:bg-amber-950/50 dark:text-amber-300'
                                      : 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-800/80 dark:bg-rose-950/50 dark:text-rose-300'
                                }`}
                              >
                                {site.fitScore}
                              </span>
                            )}
                            {site.searchQueries && site.searchQueries.length > 0 && (
                              <span
                                className="max-w-[180px] truncate text-[10px] text-slate-400 dark:text-slate-500"
                                title={`Google Search queries: ${site.searchQueries.join(', ')}`}
                              >
                                Query: {site.searchQueries[0]}
                              </span>
                            )}
                          </div>
                        )}
                        <p
                          className="line-clamp-2 text-slate-700 dark:text-slate-300"
                          title={site.aiOverview || site.remarks}
                        >
                          {site.aiOverview || site.remarks || '—'}
                        </p>
                        {site.qualityAnalysis && (
                          <p
                            className="mt-0.5 line-clamp-2 text-[11px] text-slate-600 dark:text-slate-400"
                            title={site.qualityAnalysis}
                          >
                            <span className="font-medium text-slate-700 dark:text-slate-300">Quality:</span>{' '}
                            {site.qualityAnalysis}
                          </p>
                        )}
                        {site.aiOverview && site.remarks && site.remarks !== site.aiOverview && (
                          <p
                            className="mt-0.5 truncate text-[11px] text-slate-400 dark:text-slate-500"
                            title={site.remarks}
                          >
                            {site.remarks}
                          </p>
                        )}
                        {site.groundingSources && site.groundingSources.length > 0 && (
                          <div className="mt-1 flex flex-wrap gap-2">
                            {site.groundingSources.slice(0, 2).map((src) => (
                              <a
                                key={src.uri}
                                href={src.uri}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-[11px] text-blue-700 hover:underline dark:text-blue-400"
                              >
                                <ExternalLink className="h-2.5 w-2.5" />
                                <span className="max-w-[160px] truncate">
                                  {src.title || src.uri}
                                </span>
                              </a>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={isResearching}
                            onClick={() => onDetectAiOverviewCategoriesSingle(site)}
                            title="Detect and add categories using Google AI Overview"
                            className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-xs font-medium text-blue-800 hover:bg-blue-100 disabled:opacity-50 dark:border-blue-800/80 dark:bg-blue-950/50 dark:text-blue-300 dark:hover:bg-blue-900/50 whitespace-nowrap"
                          >
                            <Sparkles className="h-3 w-3" />
                            AI Overview
                          </button>
                          <button
                            type="button"
                            disabled={isResearching}
                            onClick={() => onResearchSingle(site)}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 whitespace-nowrap"
                          >
                            <RefreshCw
                              className={`h-3.5 w-3.5 ${
                                site.researchStatus === 'In Progress' ? 'animate-spin' : ''
                              }`}
                            />
                            {needsAgain ? 'Research Again' : 'Research Now'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {editingCategoriesSite && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 dark:bg-slate-950/75"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-lg rounded-lg border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3 dark:border-slate-800">
              <div>
                <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Manage Categories — {editingCategoriesSite.domainName}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  First tag is the primary category; all tags are searchable and synced to your spreadsheet.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingCategoriesSite(null)}
                className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:text-slate-500 dark:hover:bg-slate-800 dark:hover:text-slate-300"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {editingCategoriesSite.aiOverview && (
              <div className="mt-3 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700 dark:border-slate-800 dark:bg-slate-800/60 dark:text-slate-300">
                <span className="font-medium text-slate-900 dark:text-slate-100">AI Overview: </span>
                {editingCategoriesSite.aiOverview}
              </div>
            )}

            <div className="mt-3 flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-slate-600 dark:text-slate-400">
                Detected &amp; custom category tags
              </span>
              <button
                type="button"
                disabled={isResearching || detectingModalCategories}
                onClick={async () => {
                  setDetectingModalCategories(true);
                  try {
                    const updated = await onDetectAiOverviewCategoriesSingle({
                      ...editingCategoriesSite,
                      categories: draftCategories,
                      category: formatCategoriesString(draftCategories),
                    });
                    if (updated) {
                      const nextCats = mergeCategories(
                        draftCategories,
                        getSiteCategories(updated),
                        { canonicalOnly: false }
                      );
                      setDraftCategories(nextCats);
                      setEditingCategoriesSite(updated);
                    }
                  } finally {
                    setDetectingModalCategories(false);
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-800 hover:bg-blue-100 disabled:opacity-50 dark:border-blue-800/80 dark:bg-blue-950/50 dark:text-blue-300 dark:hover:bg-blue-900/50"
              >
                <Sparkles className="h-3.5 w-3.5" />
                {detectingModalCategories
                  ? 'Detecting via AI Overview...'
                  : 'Detect with Google AI Overview'}
              </button>
            </div>

            <div className="mt-3">
              <CategoryTagEditor
                categories={draftCategories}
                onChange={setDraftCategories}
              />
            </div>

            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingCategoriesSite(null)}
                className="rounded-md border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  onUpdateSite(editingCategoriesSite.id, {
                    categories: draftCategories,
                    category: formatCategoriesString(draftCategories),
                  });
                  setEditingCategoriesSite(null);
                }}
                className="rounded-md bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800"
              >
                Save Categories
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
