import React, { useMemo, useState } from 'react';
import { Archive, Download, Edit3, ExternalLink, FileSpreadsheet, History, RefreshCw, Search, Sparkles, Trash2, Upload, X } from 'lucide-react';
import {
  computeDealStatus,
  computeFinalReport,
  exportOutreachCsv,
  exportOutreachExcel,
} from '../services/outreachUtils.ts';
import {
  formatCategoriesString,
  getSiteCategories,
  isResearchCompleted,
  mergeCategories,
  siteMatchesCategoryFilter,
  siteMatchesSearchQuery,
} from '../shared/researchCategories.ts';
import { isFinalizedDealSite } from '../services/googleSheets.ts';
import type {
  ActivityLogEntry,
  EmailStatus,
  OriginalDataRow,
  OutreachSettings,
  ReplyStatus,
  ResearchStatus,
  SheetConfig,
  WebsiteRow,
} from '../shared/types.ts';
import {
  CategoryTagEditor,
  CategoryTags,
  MultiCategoryFilter,
} from './CategoryControls.tsx';

interface WebsitesTableViewProps {
  sites: WebsiteRow[];
  originalRows: OriginalDataRow[];
  activityLog: ActivityLogEntry[];
  settings?: OutreachSettings;
  sheetConfig?: SheetConfig;
  syncingSheet: boolean;
  savingFinalResults?: boolean;
  isResearching?: boolean;
  onOpenImport: () => void;
  onSyncToSheet: () => void;
  onSaveFinalResults: () => void;
  onUpdateSite: (siteId: string, patch: Partial<WebsiteRow>) => void;
  onDeleteSite: (site: WebsiteRow) => void;
  onDetectAiOverviewCategoriesSingle?: (
    site: WebsiteRow
  ) => Promise<WebsiteRow | null>;
  onClearAll: () => void;
}

export const WebsitesTableView: React.FC<WebsitesTableViewProps> = ({
  sites,
  originalRows,
  activityLog,
  settings,
  sheetConfig,
  syncingSheet,
  savingFinalResults = false,
  isResearching = false,
  onOpenImport,
  onSyncToSheet,
  onSaveFinalResults,
  onUpdateSite,
  onDeleteSite,
  onDetectAiOverviewCategoriesSingle,
  onClearAll,
}) => {
  const [search, setSearch] = useState('');
  const [selectedCategories, setSelectedCategories] = useState<string[]>([]);
  const [categoryMatchMode, setCategoryMatchMode] = useState<'any' | 'all'>('any');
  const [researchFilter, setResearchFilter] = useState<string>('ALL');
  const [emailFilter, setEmailFilter] = useState<string>('ALL');
  const [replyFilter, setReplyFilter] = useState<string>('ALL');
  const [countryFilter, setCountryFilter] = useState<string>('ALL');
  const [minDaFilter, setMinDaFilter] = useState<string>('');
  const [minTrafficFilter, setMinTrafficFilter] = useState<string>('');
  const [sortBy, setSortBy] = useState<'no' | 'domain' | 'price' | 'status'>('no');
  const [editingSite, setEditingSite] = useState<WebsiteRow | null>(null);
  const [detectingAiCategories, setDetectingAiCategories] = useState(false);
  const [historySite, setHistorySite] = useState<WebsiteRow | null>(null);
  const [expandedOriginalHistoryIds, setExpandedOriginalHistoryIds] = useState<Record<string, boolean>>({});
  const [showOriginalTab, setShowOriginalTab] = useState(false);

  const stage1Pct = settings?.stage1Percent ?? 20;
  const stage2Pct = settings?.stage2Percent ?? 35;

  const isArchivedSite = (s: WebsiteRow) =>
    s.negotiationStage === 'Spreadsheet Archived' || Boolean(s.spreadsheetVerifiedAtPKT);

  const activeSites = useMemo(
    () => sites.filter((s) => !isArchivedSite(s)),
    [sites]
  );

  const archivedCount = sites.length - activeSites.length;

  const uniqueCountries = useMemo(() => {
    const set = new Set<string>();
    for (const s of activeSites) {
      if (s.country) set.add(s.country);
    }
    return Array.from(set).sort();
  }, [activeSites]);

  const filteredSites = useMemo(() => {
    const minDaVal = minDaFilter.trim() ? Number(minDaFilter.trim()) : null;
    const minTrafficVal = minTrafficFilter.trim()
      ? Number(minTrafficFilter.trim())
      : null;

    const matched = activeSites.filter((s) => {
      if (!siteMatchesCategoryFilter(s, selectedCategories, categoryMatchMode)) {
        return false;
      }
      if (researchFilter !== 'ALL') {
        if (researchFilter === 'Completed') {
          if (!isResearchCompleted(s.researchStatus)) return false;
        } else if (s.researchStatus !== researchFilter) {
          return false;
        }
      }
      if (emailFilter !== 'ALL' && s.emailStatus !== emailFilter) return false;
      if (replyFilter !== 'ALL' && s.replyStatus !== replyFilter) return false;
      if (countryFilter !== 'ALL' && s.country !== countryFilter) return false;
      if (minDaVal !== null && Number.isFinite(minDaVal) && minDaVal > 0) {
        if ((s.da ?? -1) < minDaVal) return false;
      }
      if (
        minTrafficVal !== null &&
        Number.isFinite(minTrafficVal) &&
        minTrafficVal > 0
      ) {
        if ((s.monthlyTraffic ?? -1) < minTrafficVal) return false;
      }
      if (!siteMatchesSearchQuery(s, search)) return false;
      return true;
    });

    if (sortBy === 'no') return matched;

    return [...matched].sort((a, b) => {
      if (sortBy === 'domain') return a.domainName.localeCompare(b.domainName);
      if (sortBy === 'status') return a.researchStatus.localeCompare(b.researchStatus);
      if (sortBy === 'price') {
        const numA = Number((a.quotedPrice || '').replace(/[^\d.]/g, '')) || Number.POSITIVE_INFINITY;
        const numB = Number((b.quotedPrice || '').replace(/[^\d.]/g, '')) || Number.POSITIVE_INFINITY;
        return numA - numB;
      }
      return a.no - b.no;
    });
  }, [
    activeSites,
    search,
    selectedCategories,
    categoryMatchMode,
    researchFilter,
    emailFilter,
    replyFilter,
    countryFilter,
    minDaFilter,
    minTrafficFilter,
    sortBy,
  ]);

  const handleSaveEdit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingSite) return;
    const cleanedCategories = getSiteCategories(editingSite);
    onUpdateSite(editingSite.id, {
      country: editingSite.country || 'Unknown',
      categories: cleanedCategories,
      category: formatCategoriesString(cleanedCategories),
      da: editingSite.da ?? null,
      pa: editingSite.pa ?? null,
      monthlyTraffic: editingSite.monthlyTraffic ?? null,
      contactEmail: editingSite.contactEmail || 'Not Found',
      secondaryEmails: editingSite.secondaryEmails,
      researchStatus: editingSite.researchStatus,
      emailStatus: editingSite.emailStatus,
      replyStatus: editingSite.replyStatus,
      quotedPrice: editingSite.quotedPrice,
      finalPrice: editingSite.finalPrice || '',
      negotiationStage: editingSite.negotiationStage || 'None',
      negotiationOffer: editingSite.negotiationOffer || '',
      negotiationStage2Offer: editingSite.negotiationStage2Offer || '',
      negotiationStage3Rate: editingSite.negotiationStage3Rate || '',
      publisherCounteroffer: editingSite.publisherCounteroffer || '',
      negotiationOutcome: editingSite.negotiationOutcome || 'In Progress',
      negotiationResponse: editingSite.negotiationResponse || '',
      paymentMethod: editingSite.paymentMethod || '',
      backlinkTerms: editingSite.backlinkTerms || '',
      dealConfirmedAtPKT: editingSite.dealConfirmedAtPKT || '',
      termsOffered: editingSite.termsOffered,
      remarks: editingSite.remarks,
      siteName: editingSite.siteName || '',
      fitScore: editingSite.fitScore || 'Unscored',
      qualityAnalysis: editingSite.qualityAnalysis || '',
      aiOverview: editingSite.aiOverview,
      categorySource: editingSite.categorySource,
      searchQueries: editingSite.searchQueries,
    });
    setEditingSite(null);
  };

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowOriginalTab(false)}
            className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              !showOriginalTab
                ? 'bg-slate-900 text-white dark:bg-blue-600 dark:text-white'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
            }`}
          >
            Active Outreach ({activeSites.length})
          </button>
          <button
            type="button"
            onClick={() => setShowOriginalTab(true)}
            className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              showOriginalTab
                ? 'bg-slate-900 text-white dark:bg-blue-600 dark:text-white'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
            }`}
          >
            Original Data ({originalRows.length})
          </button>
          {archivedCount > 0 && (
            <span
              className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-2.5 py-1 text-[11px] font-medium text-emerald-800 whitespace-nowrap dark:bg-emerald-950/60 dark:text-emerald-300"
              title="Finalized deals verified & saved permanently in Google Sheets and removed from active view"
            >
              <Archive className="h-3 w-3" />
              {archivedCount} Archived in Sheet
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onOpenImport}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            <Upload className="h-3.5 w-3.5" />
            Import
          </button>
          <button
            type="button"
            onClick={onSyncToSheet}
            disabled={syncingSheet || sites.length === 0}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${syncingSheet ? 'animate-spin' : ''}`} />
            {syncingSheet ? 'Syncing...' : 'Sync to Google Sheet'}
          </button>
          <button
            type="button"
            onClick={onSaveFinalResults}
            disabled={savingFinalResults || sites.length === 0}
            title="Save confirmed/finalized deals to the Final Results worksheet"
            className="inline-flex items-center gap-1.5 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-800 hover:bg-emerald-100 disabled:opacity-50 whitespace-nowrap dark:border-emerald-800/80 dark:bg-emerald-950/60 dark:text-emerald-300 dark:hover:bg-emerald-950"
          >
            <FileSpreadsheet className={`h-3.5 w-3.5 ${savingFinalResults ? 'animate-pulse' : ''}`} />
            {savingFinalResults
              ? 'Saving...'
              : `Save Final Results (${sites.filter(isFinalizedDealSite).length})`}
          </button>
          <button
            type="button"
            disabled={sites.length === 0}
            onClick={() => exportOutreachCsv(sites)}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            <Download className="h-3.5 w-3.5" />
            CSV
          </button>
          <button
            type="button"
            disabled={sites.length === 0}
            onClick={() =>
              exportOutreachExcel(
                sites,
                originalRows,
                computeFinalReport(sites, originalRows),
                activityLog
              )
            }
            className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" />
            Excel (.xlsx)
          </button>
          <button
            type="button"
            onClick={onClearAll}
            disabled={sites.length === 0 && originalRows.length === 0}
            className="inline-flex items-center gap-1.5 rounded-md border border-rose-200 bg-white px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50 whitespace-nowrap dark:border-rose-800/80 dark:bg-slate-800 dark:text-rose-400 dark:hover:bg-rose-950/50"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Clear
          </button>
        </div>
      </div>

      {/* Google Sheets Synchronization Status Bar */}
      {sheetConfig?.spreadsheetId && (
        <div
          className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-4 py-2.5 text-xs ${
            sheetConfig.lastSyncStatus === 'error'
              ? 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-800/80 dark:bg-rose-950/50 dark:text-rose-300'
              : sheetConfig.lastSyncStatus === 'syncing'
                ? 'border-blue-200 bg-blue-50 text-blue-800 dark:border-blue-800/80 dark:bg-blue-950/50 dark:text-blue-300'
                : 'border-slate-200 bg-white text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300'
          }`}
        >
          <div className="flex flex-wrap items-center gap-2">
            <FileSpreadsheet className="h-3.5 w-3.5 shrink-0" />
            <span className="font-medium">
              Google Sheet: {sheetConfig.spreadsheetTitle || sheetConfig.spreadsheetId}
            </span>
            <span className="text-slate-400 dark:text-slate-500">·</span>
            <span>
              Worksheets: <span className="font-medium">{sheetConfig.workingTabName || 'Outreach Master'}</span> &amp;{' '}
              <span className="font-medium">{sheetConfig.finalResultsTabName || 'Final Results'}</span>
            </span>
          </div>
          <div className="font-mono-tabular">
            {sheetConfig.lastSyncStatus === 'error'
              ? `Sync error: ${sheetConfig.lastSyncError || 'Synchronization failed — local data preserved'}`
              : sheetConfig.lastSyncStatus === 'syncing' || syncingSheet
                ? 'Synchronizing with Google Sheets...'
                : sheetConfig.lastSyncedPKT
                  ? `Synced ${sheetConfig.lastSyncedPKT}`
                  : 'Connected — ready to sync'}
          </div>
        </div>
      )}

      {!showOriginalTab ? (
        <>
          {/* Filter Bar */}
          <div className="space-y-2 rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-8">
              <div className="relative lg:col-span-2">
                <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400 dark:text-slate-500" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search domain, country, or categories (e.g. Finance, Tech)..."
                  className="w-full rounded-md border border-slate-200 bg-white py-1.5 pl-9 pr-8 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-blue-500"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch('')}
                    className="absolute right-2.5 top-2 text-slate-400 hover:text-slate-700 dark:text-slate-500 dark:hover:text-slate-300"
                    aria-label="Clear search"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              <MultiCategoryFilter
                sites={activeSites}
                selectedCategories={selectedCategories}
                matchMode={categoryMatchMode}
                onChangeSelected={setSelectedCategories}
                onChangeMatchMode={setCategoryMatchMode}
              />
              <select
                value={countryFilter}
                onChange={(e) => setCountryFilter(e.target.value)}
                aria-label="Filter by country"
                className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              >
                <option value="ALL">All Countries</option>
                {uniqueCountries.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              <select
                value={researchFilter}
                onChange={(e) => setResearchFilter(e.target.value)}
                aria-label="Filter by research status"
                className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              >
                <option value="ALL">All Research Statuses</option>
                <option value="Pending">Pending</option>
                <option value="In Progress">In Progress</option>
                <option value="Completed">Completed</option>
                <option value="Failed">Failed</option>
                <option value="Website Inaccessible">Website Inaccessible</option>
                <option value="Needs Manual Research">Needs Manual Research</option>
              </select>
              <select
                value={emailFilter}
                onChange={(e) => setEmailFilter(e.target.value)}
                aria-label="Filter by email status"
                className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              >
                <option value="ALL">All Email Statuses</option>
                <option value="Not Started">Not Started</option>
                <option value="Sent">Sent</option>
                <option value="Failed">Failed</option>
                <option value="Skipped — No Email">Skipped — No Email</option>
                <option value="Skipped — Invalid Email">Skipped — Invalid Email</option>
                <option value="Pending Manual Action">Pending Manual Action</option>
              </select>
              <select
                value={replyFilter}
                onChange={(e) => setReplyFilter(e.target.value)}
                aria-label="Filter by reply status"
                className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              >
                <option value="ALL">All Replies</option>
                <option value="No Reply">No Reply</option>
                <option value="Replied — Interested">Interested</option>
                <option value="Replied — Price Quoted">Price Quoted</option>
                <option value="Replied — Declined">Declined</option>
                <option value="Bounced">Bounced</option>
              </select>
              <select
                value={sortBy}
                onChange={(e) =>
                  setSortBy(e.target.value as 'no' | 'domain' | 'price' | 'status')
                }
                aria-label="Sort results"
                className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              >
                <option value="no">Sort: Order</option>
                <option value="domain">Sort: Domain</option>
                <option value="status">Sort: Status</option>
                <option value="price">Sort: Price</option>
              </select>
            </div>
            <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
              <div className="flex items-center gap-1.5">
                <label className="text-[11px] text-slate-500 dark:text-slate-400">Min DA</label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={minDaFilter}
                  onChange={(e) => setMinDaFilter(e.target.value)}
                  placeholder="Any"
                  className="w-20 rounded-md border border-slate-200 bg-white px-2 py-1 font-mono-tabular text-xs text-slate-800 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-blue-500"
                />
              </div>
              <div className="flex items-center gap-1.5">
                <label className="text-[11px] text-slate-500 dark:text-slate-400">Min Traffic</label>
                <input
                  type="number"
                  min={0}
                  value={minTrafficFilter}
                  onChange={(e) => setMinTrafficFilter(e.target.value)}
                  placeholder="Any"
                  className="w-24 rounded-md border border-slate-200 bg-white px-2 py-1 font-mono-tabular text-xs text-slate-800 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-blue-500"
                />
              </div>
              {(selectedCategories.length > 0 ||
                countryFilter !== 'ALL' ||
                minDaFilter ||
                minTrafficFilter ||
                search) && (
                <button
                  type="button"
                  onClick={() => {
                    setSearch('');
                    setSelectedCategories([]);
                    setCountryFilter('ALL');
                    setResearchFilter('ALL');
                    setEmailFilter('ALL');
                    setReplyFilter('ALL');
                    setMinDaFilter('');
                    setMinTrafficFilter('');
                  }}
                  className="ml-auto text-xs font-medium text-blue-700 hover:underline dark:text-blue-400"
                >
                  Reset Filters ({filteredSites.length} shown)
                </button>
              )}
            </div>
          </div>

          {/* Data Grid */}
          <div className="overflow-hidden rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
            {filteredSites.length === 0 ? (
              <div className="px-6 py-14 text-center">
                <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                  {sites.length === 0
                    ? 'No publisher websites imported yet'
                    : 'No rows match the current filters'}
                </p>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  {sites.length === 0
                    ? 'Import URLs from your Google Sheet Column A or upload an Excel/CSV file.'
                    : 'Try clearing one of the status or search filters above.'}
                </p>
                {sites.length === 0 && (
                  <button
                    type="button"
                    onClick={onOpenImport}
                    className="mt-4 rounded-md bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800"
                  >
                    Import Websites
                  </button>
                )}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-800 dark:bg-slate-800/70 dark:text-slate-300">
                      <th className="px-3 py-2.5 font-medium">Actions</th>
                      <th className="px-3 py-2.5 font-medium">No.</th>
                      <th className="px-3 py-2.5 font-medium">Domain Name</th>
                      <th className="px-3 py-2.5 font-medium text-right">DA</th>
                      <th className="px-3 py-2.5 font-medium text-right">PA</th>
                      <th className="px-3 py-2.5 font-medium text-right">Traffic</th>
                      <th className="px-3 py-2.5 font-medium">Country</th>
                      <th className="px-3 py-2.5 font-medium">Research Status</th>
                      <th className="px-3 py-2.5 font-medium">Contact Email</th>
                      <th className="px-3 py-2.5 font-medium">Email Status</th>
                      <th className="px-3 py-2.5 font-medium">Sent Date</th>
                      <th className="px-3 py-2.5 font-medium">Reply Status</th>
                      <th className="px-3 py-2.5 font-medium text-right">Quoted Price</th>
                      <th className="px-3 py-2.5 font-medium text-right">Stage 1 ({stage1Pct}%)</th>
                      <th className="px-3 py-2.5 font-medium text-right">Stage 2 ({stage2Pct}%)</th>
                      <th className="px-3 py-2.5 font-medium text-right">Stage 3 / Counter</th>
                      <th className="px-3 py-2.5 font-medium">Negotiation</th>
                      <th className="px-3 py-2.5 font-medium text-right">Final Price</th>
                      <th className="px-3 py-2.5 font-medium">Deal Terms</th>
                      <th className="px-3 py-2.5 font-medium">Remarks</th>
                      <th className="px-3 py-2.5 font-medium">Categories</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {filteredSites.map((s) => (
                      <tr key={s.id} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/50">
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => setEditingSite({ ...s, finalPrice: s.finalPrice || '' })}
                              className="inline-flex items-center gap-1 rounded px-2 py-1 text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => onDeleteSite(s)}
                              disabled={isResearching}
                              className="inline-flex items-center gap-1 rounded px-2 py-1 text-rose-600 hover:bg-rose-50 hover:text-rose-800 disabled:cursor-not-allowed disabled:opacity-40 dark:text-rose-400 dark:hover:bg-rose-950/50 dark:hover:text-rose-300"
                              title={
                                isResearching
                                  ? 'Stop active research before deleting a website'
                                  : `Delete ${s.domainName}`
                              }
                              aria-label={`Delete ${s.domainName}`}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              Delete
                            </button>
                            {(s.emailStatus === 'Sent' ||
                              Boolean(s.emailHistory?.length) ||
                              Boolean(s.initialEmailBody)) && (
                              <button
                                type="button"
                                onClick={() => setHistorySite(s)}
                                className="inline-flex items-center gap-1 rounded px-2 py-1 text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
                                title="View complete email & negotiation history"
                              >
                                <History className="h-3.5 w-3.5" />
                                History
                              </button>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 font-mono-tabular text-slate-500 dark:text-slate-400">
                          {s.no}
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="flex items-center gap-1.5">
                            <span className="font-medium text-slate-900 dark:text-slate-100">
                              {s.domainName}
                            </span>
                            <a
                              href={s.websiteUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-slate-400 hover:text-blue-700 dark:text-slate-500 dark:hover:text-blue-400"
                              aria-label={`Open ${s.domainName}`}
                            >
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          </div>
                          {s.siteName &&
                            s.siteName.toLowerCase() !== s.domainName.toLowerCase() && (
                              <p className="text-[11px] text-slate-500 dark:text-slate-400">{s.siteName}</p>
                            )}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono-tabular text-slate-700 dark:text-slate-300">
                          {s.da ?? '—'}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono-tabular text-slate-700 dark:text-slate-300">
                          {s.pa ?? '—'}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono-tabular text-slate-700 dark:text-slate-300">
                          {s.monthlyTraffic !== undefined && s.monthlyTraffic !== null
                            ? s.monthlyTraffic.toLocaleString()
                            : '—'}
                        </td>
                        <td className="px-3 py-2.5 text-slate-700 dark:text-slate-300">{s.country}</td>
                        <td className="px-3 py-2.5">
                          <span
                            className={`font-medium ${
                              isResearchCompleted(s.researchStatus)
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : s.researchStatus === 'In Progress'
                                  ? 'text-blue-700 dark:text-blue-400'
                                  : s.researchStatus === 'Failed' ||
                                      s.researchStatus === 'Website Inaccessible'
                                    ? 'text-rose-700 dark:text-rose-400'
                                    : s.researchStatus === 'Needs Manual Research'
                                      ? 'text-amber-700 dark:text-amber-400'
                                      : 'text-slate-500 dark:text-slate-400'
                            }`}
                          >
                            {s.researchStatus === 'Researched' ? 'Completed' : s.researchStatus}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 font-mono-tabular text-slate-800 dark:text-slate-200">
                          {s.contactEmail || '—'}
                        </td>
                        <td className="px-3 py-2.5">
                          <span
                            className={`font-medium ${
                              s.emailStatus === 'Sent'
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : s.emailStatus === 'Failed'
                                  ? 'text-rose-700 dark:text-rose-400'
                                  : s.emailStatus.startsWith('Skipped')
                                    ? 'text-slate-500 dark:text-slate-400'
                                    : 'text-slate-700 dark:text-slate-300'
                            }`}
                          >
                            {s.emailStatus}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 font-mono-tabular text-slate-600 whitespace-nowrap dark:text-slate-400">
                          {s.emailSentDate || '—'}
                        </td>
                        <td className="px-3 py-2.5">
                          <span
                            className={`font-medium ${
                              s.replyStatus === 'Replied — Interested' ||
                              s.replyStatus === 'Replied — Price Quoted'
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : s.replyStatus === 'Bounced' ||
                                    s.replyStatus === 'Replied — Declined'
                                  ? 'text-rose-700 dark:text-rose-400'
                                  : 'text-slate-500 dark:text-slate-400'
                            }`}
                          >
                            {s.replyStatus}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono-tabular font-medium text-slate-900 dark:text-slate-100">
                          {s.quotedPrice || '—'}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono-tabular font-medium text-blue-700 dark:text-blue-400">
                          {s.negotiationOffer || '—'}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono-tabular font-medium text-slate-800 dark:text-slate-200">
                          {s.negotiationStage2Offer || '—'}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono-tabular font-medium text-amber-700 dark:text-amber-400">
                          {s.negotiationStage3Rate || s.publisherCounteroffer || '—'}
                        </td>
                        <td className="px-3 py-2.5 text-slate-700 whitespace-nowrap dark:text-slate-300">
                          {s.emailStatus === 'Sent' || (s.negotiationStage && s.negotiationStage !== 'None')
                            ? computeDealStatus(s)
                            : '—'}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono-tabular font-medium text-emerald-700 dark:text-emerald-400">
                          {s.finalPrice || '—'}
                        </td>
                        <td className="px-3 py-2.5 text-slate-600 whitespace-nowrap dark:text-slate-400">
                          {s.paymentMethod || s.backlinkTerms
                            ? [s.backlinkTerms, s.paymentMethod, s.dealConfirmedAtPKT]
                                .filter(Boolean)
                                .join(' · ')
                            : '—'}
                        </td>
                        <td
                          className="max-w-xs truncate px-3 py-2.5 text-slate-600 dark:text-slate-400"
                          title={s.remarks}
                        >
                          {s.remarks || '—'}
                        </td>
                        <td className="min-w-[180px] max-w-xs px-3 py-2.5">
                          <CategoryTags
                            site={s}
                            maxVisible={4}
                            onEditClick={() =>
                              setEditingSite({
                                ...s,
                                categories: getSiteCategories(s),
                                finalPrice: s.finalPrice || '',
                              })
                            }
                          />
                          {s.categorySource === 'google-ai-overview' && (
                            <span
                              className="mt-1 inline-block text-[10px] font-medium text-emerald-700 dark:text-emerald-400"
                              title={s.aiOverview || 'Detected via Google AI Overview'}
                            >
                              via Google AI Overview
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      ) : (
        /* Original Data Tab */
        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <div className="border-b border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-800/70 dark:text-slate-300">
            Original raw import inputs are preserved untouched here with domain duplicate flags.
          </div>
          {originalRows.length === 0 ? (
            <div className="px-6 py-12 text-center text-xs text-slate-500 dark:text-slate-400">
              No original import records yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-800 dark:bg-slate-800/70 dark:text-slate-300">
                    <th className="px-3 py-2.5 font-medium">No.</th>
                    <th className="px-3 py-2.5 font-medium">Original Input</th>
                    <th className="px-3 py-2.5 font-medium">Normalized URL</th>
                    <th className="px-3 py-2.5 font-medium">Domain Name</th>
                    <th className="px-3 py-2.5 font-medium">Duplicate Status</th>
                    <th className="px-3 py-2.5 font-medium">Imported At (PKT)</th>
                    <th className="px-3 py-2.5 font-medium">Source</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {originalRows.map((row) => (
                    <tr key={row.rowNumber} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/50">
                      <td className="px-3 py-2.5 font-mono-tabular text-slate-500 dark:text-slate-400">
                        {row.rowNumber}
                      </td>
                      <td className="px-3 py-2.5 font-mono-tabular text-slate-800 dark:text-slate-200">
                        {row.rawInput}
                      </td>
                      <td className="px-3 py-2.5 font-mono-tabular text-slate-600 dark:text-slate-400">
                        {row.normalizedUrl || '—'}
                      </td>
                      <td className="px-3 py-2.5 font-medium text-slate-900 dark:text-slate-100">
                        {row.domainName || '—'}
                      </td>
                      <td className="px-3 py-2.5">
                        <span
                          className={`font-medium ${
                            row.duplicateStatus === 'Unique'
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : row.duplicateStatus.startsWith('Duplicate')
                                ? 'text-amber-700 dark:text-amber-400'
                                : 'text-rose-700 dark:text-rose-400'
                          }`}
                        >
                          {row.duplicateStatus}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 font-mono-tabular text-slate-600 dark:text-slate-400">
                        {row.importedAtPKT}
                      </td>
                      <td className="px-3 py-2.5 text-slate-600 dark:text-slate-400">{row.source}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Inline Edit Drawer/Modal */}
      {editingSite && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 dark:bg-slate-950/75"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={handleSaveEdit}
            className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-lg border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3 dark:border-slate-800">
              <div>
                <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Edit {editingSite.domainName}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">{editingSite.websiteUrl}</p>
              </div>
              <button
                type="button"
                onClick={() => setEditingSite(null)}
                className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:text-slate-500 dark:hover:bg-slate-800 dark:hover:text-slate-300"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Website Name
                </label>
                <input
                  type="text"
                  value={editingSite.siteName || ''}
                  onChange={(e) =>
                    setEditingSite({ ...editingSite, siteName: e.target.value })
                  }
                  placeholder={editingSite.domainName}
                  className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-900 placeholder:text-slate-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">Country</label>
                <input
                  type="text"
                  value={editingSite.country}
                  onChange={(e) =>
                    setEditingSite({ ...editingSite, country: e.target.value })
                  }
                  className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">DA</label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={editingSite.da ?? ''}
                    onChange={(e) =>
                      setEditingSite({
                        ...editingSite,
                        da: e.target.value === '' ? null : Number(e.target.value),
                      })
                    }
                    placeholder="Optional"
                    className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 font-mono-tabular text-sm text-slate-900 placeholder:text-slate-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">PA</label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={editingSite.pa ?? ''}
                    onChange={(e) =>
                      setEditingSite({
                        ...editingSite,
                        pa: e.target.value === '' ? null : Number(e.target.value),
                      })
                    }
                    placeholder="Optional"
                    className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 font-mono-tabular text-sm text-slate-900 placeholder:text-slate-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Monthly Traffic
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={editingSite.monthlyTraffic ?? ''}
                    onChange={(e) =>
                      setEditingSite({
                        ...editingSite,
                        monthlyTraffic:
                          e.target.value === '' ? null : Number(e.target.value),
                      })
                    }
                    placeholder="Optional"
                    className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 font-mono-tabular text-sm text-slate-900 placeholder:text-slate-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500"
                  />
                </div>
              </div>
              <div className="sm:col-span-2">
                <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Categories (Primary first, multi-niche supported)
                  </label>
                  {onDetectAiOverviewCategoriesSingle && (
                    <button
                      type="button"
                      disabled={isResearching || detectingAiCategories}
                      onClick={async () => {
                        setDetectingAiCategories(true);
                        try {
                          const updated = await onDetectAiOverviewCategoriesSingle(editingSite);
                          if (updated) {
                            const merged = mergeCategories(
                              getSiteCategories(editingSite),
                              getSiteCategories(updated),
                              { canonicalOnly: false }
                            );
                            setEditingSite((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    country:
                                      prev.country && prev.country !== 'Unknown'
                                        ? prev.country
                                        : updated.country,
                                    categories: merged,
                                    category: formatCategoriesString(merged),
                                    siteName: updated.siteName || prev.siteName,
                                    fitScore:
                                      updated.fitScore && updated.fitScore !== 'Unscored'
                                        ? updated.fitScore
                                        : prev.fitScore,
                                    qualityAnalysis:
                                      updated.qualityAnalysis || prev.qualityAnalysis,
                                    aiOverview: updated.aiOverview || prev.aiOverview,
                                    categorySource:
                                      updated.categorySource || prev.categorySource,
                                    searchQueries:
                                      updated.searchQueries || prev.searchQueries,
                                    groundingSources:
                                      updated.groundingSources || prev.groundingSources,
                                    remarks: updated.remarks || prev.remarks,
                                  }
                                : prev
                            );
                          }
                        } finally {
                          setDetectingAiCategories(false);
                        }
                      }}
                      className="inline-flex items-center gap-1.5 rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-800 hover:bg-blue-100 disabled:opacity-50 dark:border-blue-800/80 dark:bg-blue-950/60 dark:text-blue-300 dark:hover:bg-blue-950"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      {detectingAiCategories
                        ? 'Detecting via AI Overview...'
                        : 'Detect Categories with Google AI Overview'}
                    </button>
                  )}
                </div>
                {editingSite.aiOverview && (
                  <div className="mb-2 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-300">
                    <span className="font-medium text-slate-900 dark:text-slate-100">
                      {editingSite.categorySource === 'google-ai-overview'
                        ? 'Google AI Overview: '
                        : editingSite.categorySource === 'url-context'
                          ? 'URL Context Overview: '
                          : 'Page Inspection Overview: '}
                    </span>
                    {editingSite.aiOverview}
                  </div>
                )}
                <CategoryTagEditor
                  categories={getSiteCategories(editingSite)}
                  onChange={(nextCats) =>
                    setEditingSite({
                      ...editingSite,
                      categories: nextCats,
                      category: formatCategoriesString(nextCats),
                    })
                  }
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Primary Contact Email
                </label>
                <input
                  type="text"
                  value={editingSite.contactEmail}
                  onChange={(e) =>
                    setEditingSite({ ...editingSite, contactEmail: e.target.value })
                  }
                  className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 font-mono-tabular text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Secondary Emails
                </label>
                <input
                  type="text"
                  value={editingSite.secondaryEmails}
                  onChange={(e) =>
                    setEditingSite({ ...editingSite, secondaryEmails: e.target.value })
                  }
                  className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 font-mono-tabular text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Research Status
                </label>
                <select
                  value={editingSite.researchStatus}
                  onChange={(e) =>
                    setEditingSite({
                      ...editingSite,
                      researchStatus: e.target.value as ResearchStatus,
                    })
                  }
                  className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                >
                  <option value="Pending">Pending</option>
                  <option value="In Progress">In Progress</option>
                  <option value="Completed">Completed</option>
                  <option value="Researched">Researched (Legacy)</option>
                  <option value="Failed">Failed</option>
                  <option value="Website Inaccessible">Website Inaccessible</option>
                  <option value="Needs Manual Research">Needs Manual Research</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Email Status
                </label>
                <select
                  value={editingSite.emailStatus}
                  onChange={(e) =>
                    setEditingSite({
                      ...editingSite,
                      emailStatus: e.target.value as EmailStatus,
                    })
                  }
                  className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                >
                  <option value="Not Started">Not Started</option>
                  <option value="Sent">Sent</option>
                  <option value="Failed">Failed</option>
                  <option value="Skipped — No Email">Skipped — No Email</option>
                  <option value="Skipped — Invalid Email">Skipped — Invalid Email</option>
                  <option value="Pending Manual Action">Pending Manual Action</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Reply Status
                </label>
                <select
                  value={editingSite.replyStatus}
                  onChange={(e) =>
                    setEditingSite({
                      ...editingSite,
                      replyStatus: e.target.value as ReplyStatus,
                    })
                  }
                  className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                >
                  <option value="No Reply">No Reply</option>
                  <option value="Replied — Interested">Replied — Interested</option>
                  <option value="Replied — Price Quoted">Replied — Price Quoted</option>
                  <option value="Replied — Declined">Replied — Declined</option>
                  <option value="Bounced">Bounced</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Quoted Price
                </label>
                <input
                  type="text"
                  value={editingSite.quotedPrice}
                  onChange={(e) =>
                    setEditingSite({ ...editingSite, quotedPrice: e.target.value })
                  }
                  placeholder="e.g. €80"
                  className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-900 placeholder:text-slate-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Final Price
                </label>
                <input
                  type="text"
                  value={editingSite.finalPrice || ''}
                  onChange={(e) =>
                    setEditingSite({ ...editingSite, finalPrice: e.target.value })
                  }
                  placeholder="e.g. €65"
                  className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-900 placeholder:text-slate-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Negotiation Stage
                </label>
                <select
                  value={editingSite.negotiationStage || 'None'}
                  onChange={(e) =>
                    setEditingSite({
                      ...editingSite,
                      negotiationStage: e.target.value as WebsiteRow['negotiationStage'],
                    })
                  }
                  className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                >
                  <option value="None">None</option>
                  <option value="Initial Contact Sent">Initial Contact Sent</option>
                  <option value="Stage 1 — Initial Offer Queued">Stage 1 — Initial Offer Queued</option>
                  <option value="Stage 1 — Offer Sent (20%)">Stage 1 — Offer Sent (20%)</option>
                  <option value="Stage 1 Sent">Stage 1 Sent</option>
                  <option value="Stage 2 — Second Offer Queued">Stage 2 — Second Offer Queued</option>
                  <option value="Stage 2 — Offer Sent (35%)">Stage 2 — Offer Sent (35%)</option>
                  <option value="Stage 2 Sent">Stage 2 Sent</option>
                  <option value="Stage 3 — Best Rate Queued">Stage 3 — Best Rate Queued</option>
                  <option value="Stage 3 — Best Rate Requested">Stage 3 — Best Rate Requested</option>
                  <option value="Stage 3 Sent">Stage 3 Sent</option>
                  <option value="Awaiting Publisher Response">Awaiting Publisher Response</option>
                  <option value="Counteroffer Received">Counteroffer Received</option>
                  <option value="Awaiting Final Approval">Awaiting Final Approval</option>
                  <option value="Deal Confirmation Queued">Deal Confirmation Queued</option>
                  <option value="Deal Confirmed">Deal Confirmed</option>
                  <option value="Spreadsheet Archived">Spreadsheet Archived</option>
                  <option value="Negotiation Rejected">Negotiation Rejected</option>
                  <option value="Manual Review Required">Manual Review Required</option>
                  <option value="Open for Stage 3">Open for Stage 3</option>
                  <option value="Accepted">Accepted</option>
                  <option value="Finalized">Finalized</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Negotiation Status
                </label>
                <select
                  value={editingSite.negotiationOutcome || 'In Progress'}
                  onChange={(e) =>
                    setEditingSite({
                      ...editingSite,
                      negotiationOutcome: e.target.value as WebsiteRow['negotiationOutcome'],
                    })
                  }
                  className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                >
                  <option value="Initial Contact Sent">Initial Contact Sent</option>
                  <option value="Awaiting Publisher Response">Awaiting Publisher Response</option>
                  <option value="In Progress">In Progress</option>
                  <option value="Stage 1 Sent">Stage 1 Sent</option>
                  <option value="Stage 2 Sent">Stage 2 Sent</option>
                  <option value="Stage 3 Sent">Stage 3 Sent</option>
                  <option value="Counteroffer Received">Counteroffer Received</option>
                  <option value="Deal Confirmed">Deal Confirmed</option>
                  <option value="Spreadsheet Archived">Spreadsheet Archived</option>
                  <option value="Negotiation Rejected">Negotiation Rejected</option>
                  <option value="Manual Review Required">Manual Review Required</option>
                  <option value="Accepted">Accepted</option>
                  <option value="Open for Stage 3">Open for Stage 3</option>
                  <option value="Negotiation Completed">Negotiation Completed</option>
                  <option value="Not Completed">Not Completed</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Stage 1 Offer ({stage1Pct}%)
                </label>
                <input
                  type="text"
                  value={editingSite.negotiationOffer || ''}
                  onChange={(e) =>
                    setEditingSite({ ...editingSite, negotiationOffer: e.target.value })
                  }
                  placeholder={`Auto-calculated (${stage1Pct}%)`}
                  className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-900 placeholder:text-slate-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Stage 2 Offer ({stage2Pct}%)
                </label>
                <input
                  type="text"
                  value={editingSite.negotiationStage2Offer || ''}
                  onChange={(e) =>
                    setEditingSite({
                      ...editingSite,
                      negotiationStage2Offer: e.target.value,
                    })
                  }
                  placeholder={`Auto-calculated (${stage2Pct}%)`}
                  className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-900 placeholder:text-slate-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Stage 3 Quoted Rate
                </label>
                <input
                  type="text"
                  value={editingSite.negotiationStage3Rate || ''}
                  onChange={(e) =>
                    setEditingSite({
                      ...editingSite,
                      negotiationStage3Rate: e.target.value,
                    })
                  }
                  placeholder="Best discounted rate"
                  className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-900 placeholder:text-slate-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Publisher Counteroffer
                </label>
                <input
                  type="text"
                  value={editingSite.publisherCounteroffer || ''}
                  onChange={(e) =>
                    setEditingSite({
                      ...editingSite,
                      publisherCounteroffer: e.target.value,
                    })
                  }
                  placeholder="e.g. $80"
                  className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-900 placeholder:text-slate-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Payment Method
                </label>
                <input
                  type="text"
                  value={editingSite.paymentMethod || ''}
                  onChange={(e) =>
                    setEditingSite({ ...editingSite, paymentMethod: e.target.value })
                  }
                  placeholder="PayPal or Payoneer"
                  className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-900 placeholder:text-slate-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Backlink Terms
                </label>
                <input
                  type="text"
                  value={editingSite.backlinkTerms || ''}
                  onChange={(e) =>
                    setEditingSite({ ...editingSite, backlinkTerms: e.target.value })
                  }
                  placeholder="Do-follow backlink"
                  className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-900 placeholder:text-slate-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Deal Confirmed Date
                </label>
                <input
                  type="text"
                  value={editingSite.dealConfirmedAtPKT || ''}
                  onChange={(e) =>
                    setEditingSite({
                      ...editingSite,
                      dealConfirmedAtPKT: e.target.value,
                    })
                  }
                  placeholder="PKT timestamp"
                  className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-900 placeholder:text-slate-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Negotiation Response
                </label>
                <input
                  type="text"
                  value={editingSite.negotiationResponse || ''}
                  onChange={(e) =>
                    setEditingSite({ ...editingSite, negotiationResponse: e.target.value })
                  }
                  placeholder="Publisher's reply to Stage 1 / 2 / 3 offer"
                  className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-900 placeholder:text-slate-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Terms Offered
                </label>
                <input
                  type="text"
                  value={editingSite.termsOffered}
                  onChange={(e) =>
                    setEditingSite({ ...editingSite, termsOffered: e.target.value })
                  }
                  placeholder="e.g. Do-follow, 12 months, PayPal"
                  className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-900 placeholder:text-slate-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500"
                />
              </div>
              <div className="sm:col-span-2">
                <div className="flex items-center justify-between gap-2">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Relevance &amp; Quality Analysis
                  </label>
                  {editingSite.fitScore && editingSite.fitScore !== 'Unscored' && (
                    <span
                      className={`rounded px-2 py-0.5 text-[11px] font-medium ${
                        editingSite.fitScore === 'High-Fit'
                          ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                          : editingSite.fitScore === 'Medium-Fit'
                            ? 'bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                            : 'bg-rose-50 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300'
                      }`}
                    >
                      {editingSite.fitScore}
                    </span>
                  )}
                </div>
                <textarea
                  rows={2}
                  value={editingSite.qualityAnalysis || ''}
                  onChange={(e) =>
                    setEditingSite({
                      ...editingSite,
                      qualityAnalysis: e.target.value,
                    })
                  }
                  placeholder="Gemini editorial relevance & quality notes"
                  className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-900 placeholder:text-slate-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">Remarks</label>
                <textarea
                  rows={2}
                  value={editingSite.remarks}
                  onChange={(e) =>
                    setEditingSite({ ...editingSite, remarks: e.target.value })
                  }
                  className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
            </div>

            <div className="mt-6 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setEditingSite(null)}
                className="rounded-md border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-md bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800"
              >
                Save Changes
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Email & Negotiation History Modal */}
      {historySite && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 dark:bg-slate-950/80"
          role="dialog"
          aria-modal="true"
        >
          <div className="flex max-h-[90vh] w-full max-w-3xl flex-col rounded-lg border border-slate-200 bg-white shadow-xl dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-6 py-4 dark:border-slate-800">
              <div>
                <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Email &amp; Negotiation History — {historySite.domainName}
                </h3>
                <p className="mt-0.5 font-mono-tabular text-xs text-slate-500 dark:text-slate-400">
                  {historySite.contactEmail} · Thread ID: {historySite.gmailThreadId || historySite.replyThreadId || 'N/A'}
                  {historySite.replyThreadId &&
                  historySite.gmailThreadId &&
                  historySite.replyThreadId !== historySite.gmailThreadId
                    ? ` · Reply Thread: ${historySite.replyThreadId}`
                    : ''}
                  {historySite.originalEmailSubject
                    ? ` · Subject: ${historySite.originalEmailSubject}`
                    : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setHistorySite(null)}
                className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:text-slate-500 dark:hover:bg-slate-800 dark:hover:text-slate-300"
                aria-label="Close history modal"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 border-b border-slate-100 bg-slate-50 px-6 py-3 text-xs dark:border-slate-800 dark:bg-slate-800/60 sm:grid-cols-6">
              <div>
                <p className="text-[10px] uppercase text-slate-500 dark:text-slate-400">Status</p>
                <p className="font-semibold text-slate-900 dark:text-slate-100">
                  {computeDealStatus(historySite)}
                </p>
              </div>
              <div>
                <p className="text-[10px] uppercase text-slate-500 dark:text-slate-400">Quoted Price</p>
                <p className="font-mono-tabular font-semibold text-slate-900 dark:text-slate-100">
                  {historySite.quotedPrice || '—'}
                </p>
              </div>
              <div>
                <p className="text-[10px] uppercase text-slate-500 dark:text-slate-400">Stage 1 ({stage1Pct}%)</p>
                <p className="font-mono-tabular font-semibold text-blue-700 dark:text-blue-400">
                  {historySite.negotiationOffer || '—'}
                </p>
              </div>
              <div>
                <p className="text-[10px] uppercase text-slate-500 dark:text-slate-400">Stage 2 ({stage2Pct}%)</p>
                <p className="font-mono-tabular font-semibold text-slate-800 dark:text-slate-200">
                  {historySite.negotiationStage2Offer || '—'}
                </p>
              </div>
              <div>
                <p className="text-[10px] uppercase text-slate-500 dark:text-slate-400">Counteroffer(s)</p>
                <p className="font-mono-tabular font-semibold text-amber-700 dark:text-amber-400">
                  {historySite.publisherCounteroffersHistory?.length
                    ? historySite.publisherCounteroffersHistory.join(', ')
                    : historySite.negotiationStage3Rate ||
                      historySite.publisherCounteroffer ||
                      '—'}
                </p>
              </div>
              <div>
                <p className="text-[10px] uppercase text-slate-500 dark:text-slate-400">Agreed Price</p>
                <p className="font-mono-tabular font-semibold text-emerald-700 dark:text-emerald-400">
                  {historySite.finalPrice || '—'}
                </p>
              </div>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto px-6 py-5">
              {historySite.emailHistory && historySite.emailHistory.length > 0 ? (
                historySite.emailHistory.map((entry, idx) => {
                  const entryKey = entry.id || `${idx}-${entry.timestampPKT}`;
                  const hasEntryTranslation = Boolean(
                    entry.translatedBody && entry.translatedBody.trim()
                  );
                  const showEntryOrig = Boolean(expandedOriginalHistoryIds[entryKey]);
                  const displaySubject = hasEntryTranslation
                    ? entry.translatedSubject || entry.subject
                    : entry.subject;
                  const displayBody = hasEntryTranslation
                    ? entry.translatedBody!
                    : entry.body;

                  return (
                    <div
                      key={entryKey}
                      className={`rounded-lg border p-4 text-xs ${
                        entry.direction === 'Outgoing'
                          ? 'border-blue-200 bg-blue-50/40 dark:border-blue-800/70 dark:bg-blue-950/30'
                          : 'border-emerald-200 bg-emerald-50/40 dark:border-emerald-800/70 dark:bg-emerald-950/30'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/70 pb-2 dark:border-slate-700/80">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`rounded px-2 py-0.5 text-[10px] font-semibold ${
                              entry.direction === 'Outgoing'
                                ? 'bg-blue-700 text-white'
                                : 'bg-emerald-700 text-white'
                            }`}
                          >
                            {entry.direction} · {entry.stageLabel}
                          </span>
                          <span className="font-mono-tabular text-[11px] text-slate-600 dark:text-slate-400">
                            {entry.fromEmail} → {entry.toEmail}
                          </span>
                          {hasEntryTranslation && (
                            <span className="rounded bg-white/80 px-2 py-0.5 text-[10px] font-medium text-emerald-800 dark:bg-emerald-950/80 dark:text-emerald-300">
                              English Translation
                              {entry.detectedLanguage ? ` (from ${entry.detectedLanguage})` : ''}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          {hasEntryTranslation && (
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedOriginalHistoryIds((prev) => ({
                                  ...prev,
                                  [entryKey]: !prev[entryKey],
                                }))
                              }
                              className="rounded border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                            >
                              {showEntryOrig ? 'Hide Original' : 'View Original'}
                            </button>
                          )}
                          <span className="font-mono-tabular text-[11px] text-slate-500 dark:text-slate-400">
                            {entry.timestampPKT}
                          </span>
                        </div>
                      </div>
                      <p className="mt-2 font-medium text-slate-900 dark:text-slate-100">
                        Subject: {displaySubject}
                      </p>
                      <pre className="mt-2 whitespace-pre-wrap font-sans text-xs leading-relaxed text-slate-700 dark:text-slate-300">
                        {displayBody}
                      </pre>
                      {hasEntryTranslation && showEntryOrig && (
                        <div className="mt-3 rounded border border-slate-200 bg-white p-3 dark:border-slate-700 dark:bg-slate-950">
                          <p className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                            Original Message
                            {entry.detectedLanguage ? ` (${entry.detectedLanguage})` : ''}
                          </p>
                          <p className="mt-1 font-medium text-slate-800 dark:text-slate-200">
                            Subject: {entry.subject}
                          </p>
                          <pre className="mt-1 whitespace-pre-wrap font-sans text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                            {entry.body}
                          </pre>
                        </div>
                      )}
                    </div>
                  );
                })
              ) : (
                <div className="space-y-3 text-xs">
                  {historySite.initialEmailBody && (
                    <div className="rounded-lg border border-blue-200 bg-blue-50/40 p-4 dark:border-blue-800/70 dark:bg-blue-950/30">
                      <p className="font-semibold text-blue-900 dark:text-blue-300">Initial Email Sent</p>
                      <pre className="mt-2 whitespace-pre-wrap font-sans text-slate-700 dark:text-slate-300">
                        {historySite.initialEmailBody}
                      </pre>
                    </div>
                  )}
                  {historySite.stage1EmailBody && (
                    <div className="rounded-lg border border-blue-200 bg-blue-50/40 p-4 dark:border-blue-800/70 dark:bg-blue-950/30">
                      <p className="font-semibold text-blue-900 dark:text-blue-300">
                        Stage 1 Negotiation Email ({stage1Pct}%)
                      </p>
                      <pre className="mt-2 whitespace-pre-wrap font-sans text-slate-700 dark:text-slate-300">
                        {historySite.stage1EmailBody}
                      </pre>
                    </div>
                  )}
                  {historySite.stage2EmailBody && (
                    <div className="rounded-lg border border-blue-200 bg-blue-50/40 p-4 dark:border-blue-800/70 dark:bg-blue-950/30">
                      <p className="font-semibold text-blue-900 dark:text-blue-300">
                        Stage 2 Negotiation Email ({stage2Pct}%)
                      </p>
                      <pre className="mt-2 whitespace-pre-wrap font-sans text-slate-700 dark:text-slate-300">
                        {historySite.stage2EmailBody}
                      </pre>
                    </div>
                  )}
                  {historySite.stage3EmailBody && (
                    <div className="rounded-lg border border-blue-200 bg-blue-50/40 p-4 dark:border-blue-800/70 dark:bg-blue-950/30">
                      <p className="font-semibold text-blue-900 dark:text-blue-300">
                        Stage 3 Negotiation Email (Best Rate)
                      </p>
                      <pre className="mt-2 whitespace-pre-wrap font-sans text-slate-700 dark:text-slate-300">
                        {historySite.stage3EmailBody}
                      </pre>
                    </div>
                  )}
                  {historySite.publisherResponsesHistory?.map((resp, idx) => (
                    <div
                      key={idx}
                      className="rounded-lg border border-emerald-200 bg-emerald-50/40 p-4 dark:border-emerald-800/70 dark:bg-emerald-950/30"
                    >
                      <p className="font-semibold text-emerald-900 dark:text-emerald-300">
                        Publisher Response #{idx + 1}
                      </p>
                      <pre className="mt-2 whitespace-pre-wrap font-sans text-slate-700 dark:text-slate-300">
                        {resp}
                      </pre>
                    </div>
                  ))}
                  {historySite.dealConfirmationEmailBody && (
                    <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 p-4 dark:border-emerald-800/70 dark:bg-emerald-950/40">
                      <p className="font-semibold text-emerald-900 dark:text-emerald-300">
                        Deal Confirmation Email ({historySite.dealConfirmationSentAtPKT || historySite.dealConfirmedAtPKT})
                      </p>
                      <pre className="mt-2 whitespace-pre-wrap font-sans text-slate-700 dark:text-slate-300">
                        {historySite.dealConfirmationEmailBody}
                      </pre>
                    </div>
                  )}
                  {!historySite.initialEmailBody &&
                    !historySite.stage1EmailBody &&
                    !historySite.publisherResponsesHistory?.length && (
                      <p className="py-8 text-center text-slate-500 dark:text-slate-400">
                        No full email bodies recorded yet for this site.
                      </p>
                    )}
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-200 px-6 py-3 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setHistorySite(null)}
                className="rounded-md border border-slate-200 bg-white px-4 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
