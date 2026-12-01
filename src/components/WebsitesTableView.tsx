import React, { useMemo, useState } from 'react';
import { Download, Edit3, ExternalLink, RefreshCw, Search, Upload, X } from 'lucide-react';
import {
  computeFinalReport,
  exportOutreachCsv,
  exportOutreachExcel,
} from '../services/outreachUtils.ts';
import type {
  ActivityLogEntry,
  EmailStatus,
  FitScore,
  OriginalDataRow,
  ReplyStatus,
  ResearchStatus,
  WebsiteRow,
} from '../shared/types.ts';

interface WebsitesTableViewProps {
  sites: WebsiteRow[];
  originalRows: OriginalDataRow[];
  activityLog: ActivityLogEntry[];
  syncingSheet: boolean;
  onOpenImport: () => void;
  onSyncToSheet: () => void;
  onUpdateSite: (siteId: string, patch: Partial<WebsiteRow>) => void;
}

export const WebsitesTableView: React.FC<WebsitesTableViewProps> = ({
  sites,
  originalRows,
  activityLog,
  syncingSheet,
  onOpenImport,
  onSyncToSheet,
  onUpdateSite,
}) => {
  const [search, setSearch] = useState('');
  const [researchFilter, setResearchFilter] = useState<string>('ALL');
  const [emailFilter, setEmailFilter] = useState<string>('ALL');
  const [replyFilter, setReplyFilter] = useState<string>('ALL');
  const [countryFilter, setCountryFilter] = useState<string>('ALL');
  const [fitFilter, setFitFilter] = useState<string>('ALL');
  const [editingSite, setEditingSite] = useState<WebsiteRow | null>(null);
  const [showOriginalTab, setShowOriginalTab] = useState(false);

  const uniqueCountries = useMemo(() => {
    const set = new Set<string>();
    for (const s of sites) {
      if (s.country) set.add(s.country);
    }
    return Array.from(set).sort();
  }, [sites]);

  const filteredSites = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sites.filter((s) => {
      if (researchFilter !== 'ALL' && s.researchStatus !== researchFilter) return false;
      if (emailFilter !== 'ALL' && s.emailStatus !== emailFilter) return false;
      if (replyFilter !== 'ALL' && s.replyStatus !== replyFilter) return false;
      if (countryFilter !== 'ALL' && s.country !== countryFilter) return false;
      if (fitFilter !== 'ALL' && s.fitScore !== fitFilter) return false;
      if (q) {
        const hay = `${s.domainName} ${s.websiteUrl} ${s.country} ${s.category} ${s.contactEmail} ${s.remarks}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [sites, search, researchFilter, emailFilter, replyFilter, countryFilter, fitFilter]);

  const handleSaveEdit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingSite) return;
    onUpdateSite(editingSite.id, {
      country: editingSite.country || 'Unknown',
      category: editingSite.category || 'Unknown',
      contactEmail: editingSite.contactEmail || 'Not Found',
      secondaryEmails: editingSite.secondaryEmails,
      researchStatus: editingSite.researchStatus,
      emailStatus: editingSite.emailStatus,
      replyStatus: editingSite.replyStatus,
      quotedPrice: editingSite.quotedPrice,
      termsOffered: editingSite.termsOffered,
      fitScore: editingSite.fitScore,
      remarks: editingSite.remarks,
    });
    setEditingSite(null);
  };

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white p-4">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowOriginalTab(false)}
            className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              !showOriginalTab
                ? 'bg-slate-900 text-white'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            Outreach Master ({sites.length})
          </button>
          <button
            type="button"
            onClick={() => setShowOriginalTab(true)}
            className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              showOriginalTab
                ? 'bg-slate-900 text-white'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            Original Data ({originalRows.length})
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onOpenImport}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
          >
            <Upload className="h-3.5 w-3.5" />
            Import
          </button>
          <button
            type="button"
            onClick={onSyncToSheet}
            disabled={syncingSheet || sites.length === 0}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${syncingSheet ? 'animate-spin' : ''}`} />
            {syncingSheet ? 'Syncing...' : 'Sync to Google Sheet'}
          </button>
          <button
            type="button"
            disabled={sites.length === 0}
            onClick={() => exportOutreachCsv(sites)}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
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
        </div>
      </div>

      {!showOriginalTab ? (
        <>
          {/* Filter Bar */}
          <div className="grid grid-cols-1 gap-2 rounded-lg border border-slate-200 bg-white p-4 sm:grid-cols-2 lg:grid-cols-6">
            <div className="relative lg:col-span-2">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search domain, email, category, remarks..."
                className="w-full rounded-md border border-slate-200 py-1.5 pl-9 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none"
              />
            </div>
            <select
              value={researchFilter}
              onChange={(e) => setResearchFilter(e.target.value)}
              aria-label="Filter by research status"
              className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800"
            >
              <option value="ALL">All Research Statuses</option>
              <option value="Pending">Pending</option>
              <option value="Researched">Researched</option>
              <option value="Website Inaccessible">Website Inaccessible</option>
              <option value="Needs Manual Research">Needs Manual Research</option>
            </select>
            <select
              value={emailFilter}
              onChange={(e) => setEmailFilter(e.target.value)}
              aria-label="Filter by email status"
              className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800"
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
              value={countryFilter}
              onChange={(e) => setCountryFilter(e.target.value)}
              aria-label="Filter by country"
              className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800"
            >
              <option value="ALL">All Countries</option>
              {uniqueCountries.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <div className="flex gap-2">
              <select
                value={fitFilter}
                onChange={(e) => setFitFilter(e.target.value)}
                aria-label="Filter by fit score"
                className="w-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800"
              >
                <option value="ALL">All Fit Scores</option>
                <option value="High-Fit">High-Fit</option>
                <option value="Medium-Fit">Medium-Fit</option>
                <option value="Low-Fit">Low-Fit</option>
                <option value="Unscored">Unscored</option>
              </select>
              <select
                value={replyFilter}
                onChange={(e) => setReplyFilter(e.target.value)}
                aria-label="Filter by reply status"
                className="w-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800"
              >
                <option value="ALL">All Replies</option>
                <option value="No Reply">No Reply</option>
                <option value="Replied — Interested">Interested</option>
                <option value="Replied — Price Quoted">Price Quoted</option>
                <option value="Replied — Declined">Declined</option>
                <option value="Bounced">Bounced</option>
              </select>
            </div>
          </div>

          {/* Data Grid */}
          <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
            {filteredSites.length === 0 ? (
              <div className="px-6 py-14 text-center">
                <p className="text-sm font-medium text-slate-900">
                  {sites.length === 0
                    ? 'No publisher websites imported yet'
                    : 'No rows match the current filters'}
                </p>
                <p className="mt-1 text-xs text-slate-500">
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
                    <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                      <th className="px-3 py-2.5 font-medium">No.</th>
                      <th className="px-3 py-2.5 font-medium">Domain / URL</th>
                      <th className="px-3 py-2.5 font-medium">Country</th>
                      <th className="px-3 py-2.5 font-medium">Category</th>
                      <th className="px-3 py-2.5 font-medium">Fit</th>
                      <th className="px-3 py-2.5 font-medium">Contact Email</th>
                      <th className="px-3 py-2.5 font-medium">Research Status</th>
                      <th className="px-3 py-2.5 font-medium">Email Status</th>
                      <th className="px-3 py-2.5 font-medium">Sent Date (PKT)</th>
                      <th className="px-3 py-2.5 font-medium">Reply Status</th>
                      <th className="px-3 py-2.5 font-medium text-right">Quoted Price</th>
                      <th className="px-3 py-2.5 font-medium">Remarks</th>
                      <th className="px-3 py-2.5 font-medium text-right">Edit</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredSites.map((s) => (
                      <tr key={s.id} className="hover:bg-slate-50/80">
                        <td className="px-3 py-2.5 font-mono-tabular text-slate-500">
                          {s.no}
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="flex items-center gap-1.5">
                            <span className="font-medium text-slate-900">
                              {s.domainName}
                            </span>
                            <a
                              href={s.websiteUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-slate-400 hover:text-blue-700"
                              aria-label={`Open ${s.domainName}`}
                            >
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-slate-700">{s.country}</td>
                        <td className="px-3 py-2.5 text-slate-700">{s.category}</td>
                        <td className="px-3 py-2.5">
                          <span
                            className={`font-medium ${
                              s.fitScore === 'High-Fit'
                                ? 'text-emerald-700'
                                : s.fitScore === 'Low-Fit'
                                  ? 'text-rose-700'
                                  : 'text-slate-600'
                            }`}
                          >
                            {s.fitScore}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 font-mono-tabular text-slate-800">
                          {s.contactEmail || '—'}
                        </td>
                        <td className="px-3 py-2.5">
                          <span
                            className={`font-medium ${
                              s.researchStatus === 'Researched'
                                ? 'text-emerald-700'
                                : s.researchStatus === 'Website Inaccessible'
                                  ? 'text-rose-700'
                                  : s.researchStatus === 'Needs Manual Research'
                                    ? 'text-amber-700'
                                    : 'text-slate-500'
                            }`}
                          >
                            {s.researchStatus}
                          </span>
                        </td>
                        <td className="px-3 py-2.5">
                          <span
                            className={`font-medium ${
                              s.emailStatus === 'Sent'
                                ? 'text-emerald-700'
                                : s.emailStatus === 'Failed'
                                  ? 'text-rose-700'
                                  : s.emailStatus.startsWith('Skipped')
                                    ? 'text-slate-500'
                                    : 'text-slate-700'
                            }`}
                          >
                            {s.emailStatus}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 font-mono-tabular text-slate-600 whitespace-nowrap">
                          {s.emailSentDate || '—'}
                        </td>
                        <td className="px-3 py-2.5">
                          <span
                            className={`font-medium ${
                              s.replyStatus === 'Replied — Interested' ||
                              s.replyStatus === 'Replied — Price Quoted'
                                ? 'text-emerald-700'
                                : s.replyStatus === 'Bounced' ||
                                    s.replyStatus === 'Replied — Declined'
                                  ? 'text-rose-700'
                                  : 'text-slate-500'
                            }`}
                          >
                            {s.replyStatus}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono-tabular font-medium text-slate-900">
                          {s.quotedPrice || '—'}
                        </td>
                        <td
                          className="max-w-xs truncate px-3 py-2.5 text-slate-600"
                          title={s.remarks}
                        >
                          {s.remarks || '—'}
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          <button
                            type="button"
                            onClick={() => setEditingSite({ ...s })}
                            className="inline-flex items-center gap-1 rounded px-2 py-1 text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                            Edit
                          </button>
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
        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
          <div className="border-b border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600">
            Original raw import inputs are preserved untouched here with domain duplicate flags.
          </div>
          {originalRows.length === 0 ? (
            <div className="px-6 py-12 text-center text-xs text-slate-500">
              No original import records yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <th className="px-3 py-2.5 font-medium">No.</th>
                    <th className="px-3 py-2.5 font-medium">Original Input</th>
                    <th className="px-3 py-2.5 font-medium">Normalized URL</th>
                    <th className="px-3 py-2.5 font-medium">Domain Name</th>
                    <th className="px-3 py-2.5 font-medium">Duplicate Status</th>
                    <th className="px-3 py-2.5 font-medium">Imported At (PKT)</th>
                    <th className="px-3 py-2.5 font-medium">Source</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {originalRows.map((row) => (
                    <tr key={row.rowNumber} className="hover:bg-slate-50/80">
                      <td className="px-3 py-2.5 font-mono-tabular text-slate-500">
                        {row.rowNumber}
                      </td>
                      <td className="px-3 py-2.5 font-mono-tabular text-slate-800">
                        {row.rawInput}
                      </td>
                      <td className="px-3 py-2.5 font-mono-tabular text-slate-600">
                        {row.normalizedUrl || '—'}
                      </td>
                      <td className="px-3 py-2.5 font-medium text-slate-900">
                        {row.domainName || '—'}
                      </td>
                      <td className="px-3 py-2.5">
                        <span
                          className={`font-medium ${
                            row.duplicateStatus === 'Unique'
                              ? 'text-emerald-700'
                              : row.duplicateStatus.startsWith('Duplicate')
                                ? 'text-amber-700'
                                : 'text-rose-700'
                          }`}
                        >
                          {row.duplicateStatus}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 font-mono-tabular text-slate-600">
                        {row.importedAtPKT}
                      </td>
                      <td className="px-3 py-2.5 text-slate-600">{row.source}</td>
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
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={handleSaveEdit}
            className="w-full max-w-xl rounded-lg border border-slate-200 bg-white p-6"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  Edit {editingSite.domainName}
                </h3>
                <p className="text-xs text-slate-500">{editingSite.websiteUrl}</p>
              </div>
              <button
                type="button"
                onClick={() => setEditingSite(null)}
                className="rounded p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-slate-700">Country</label>
                <input
                  type="text"
                  value={editingSite.country}
                  onChange={(e) =>
                    setEditingSite({ ...editingSite, country: e.target.value })
                  }
                  className="mt-1 w-full rounded-md border border-slate-200 px-3 py-1.5 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Category</label>
                <input
                  type="text"
                  value={editingSite.category}
                  onChange={(e) =>
                    setEditingSite({ ...editingSite, category: e.target.value })
                  }
                  className="mt-1 w-full rounded-md border border-slate-200 px-3 py-1.5 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Primary Contact Email
                </label>
                <input
                  type="text"
                  value={editingSite.contactEmail}
                  onChange={(e) =>
                    setEditingSite({ ...editingSite, contactEmail: e.target.value })
                  }
                  className="mt-1 w-full rounded-md border border-slate-200 px-3 py-1.5 font-mono-tabular text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Secondary Emails
                </label>
                <input
                  type="text"
                  value={editingSite.secondaryEmails}
                  onChange={(e) =>
                    setEditingSite({ ...editingSite, secondaryEmails: e.target.value })
                  }
                  className="mt-1 w-full rounded-md border border-slate-200 px-3 py-1.5 font-mono-tabular text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">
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
                  className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm"
                >
                  <option value="Pending">Pending</option>
                  <option value="Researched">Researched</option>
                  <option value="Website Inaccessible">Website Inaccessible</option>
                  <option value="Needs Manual Research">Needs Manual Research</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">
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
                  className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm"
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
                <label className="block text-xs font-medium text-slate-700">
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
                  className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm"
                >
                  <option value="No Reply">No Reply</option>
                  <option value="Replied — Interested">Replied — Interested</option>
                  <option value="Replied — Price Quoted">Replied — Price Quoted</option>
                  <option value="Replied — Declined">Replied — Declined</option>
                  <option value="Bounced">Bounced</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Fit Score</label>
                <select
                  value={editingSite.fitScore}
                  onChange={(e) =>
                    setEditingSite({
                      ...editingSite,
                      fitScore: e.target.value as FitScore,
                    })
                  }
                  className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm"
                >
                  <option value="High-Fit">High-Fit</option>
                  <option value="Medium-Fit">Medium-Fit</option>
                  <option value="Low-Fit">Low-Fit</option>
                  <option value="Unscored">Unscored</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Quoted Price
                </label>
                <input
                  type="text"
                  value={editingSite.quotedPrice}
                  onChange={(e) =>
                    setEditingSite({ ...editingSite, quotedPrice: e.target.value })
                  }
                  placeholder="e.g. €80"
                  className="mt-1 w-full rounded-md border border-slate-200 px-3 py-1.5 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Terms Offered
                </label>
                <input
                  type="text"
                  value={editingSite.termsOffered}
                  onChange={(e) =>
                    setEditingSite({ ...editingSite, termsOffered: e.target.value })
                  }
                  placeholder="e.g. Do-follow, 12 months, PayPal"
                  className="mt-1 w-full rounded-md border border-slate-200 px-3 py-1.5 text-sm"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700">Remarks</label>
                <textarea
                  rows={2}
                  value={editingSite.remarks}
                  onChange={(e) =>
                    setEditingSite({ ...editingSite, remarks: e.target.value })
                  }
                  className="mt-1 w-full rounded-md border border-slate-200 px-3 py-1.5 text-sm"
                />
              </div>
            </div>

            <div className="mt-6 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setEditingSite(null)}
                className="rounded-md border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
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
    </div>
  );
};
