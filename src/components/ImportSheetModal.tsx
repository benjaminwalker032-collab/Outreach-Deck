import React, { useEffect, useState } from 'react';
import { FileSpreadsheet, Link2, Plus, Upload, X } from 'lucide-react';
import {
  createOutreachSpreadsheet,
  fetchSpreadsheetMetadata,
  readSheetImportRows,
  type SpreadsheetMetadata,
} from '../services/googleSheets.ts';
import {
  parseUploadedSpreadsheet,
  type ImportedSiteInput,
} from '../services/outreachUtils.ts';
import type { SheetConfig } from '../shared/types.ts';

interface ImportSheetModalProps {
  open: boolean;
  accessToken: string | null;
  sheetConfig: SheetConfig;
  onClose: () => void;
  onSheetConnected: (meta: SpreadsheetMetadata, workingTab: string, sourceTab: string) => Promise<void>;
  onImportUrls: (urls: Array<string | ImportedSiteInput>, sourceLabel: string) => Promise<void>;
  onRequireSignIn: () => Promise<void>;
}

export const ImportSheetModal: React.FC<ImportSheetModalProps> = ({
  open,
  accessToken,
  sheetConfig,
  onClose,
  onSheetConnected,
  onImportUrls,
  onRequireSignIn,
}) => {
  const [activeTab, setActiveTab] = useState<'sheet' | 'file' | 'paste'>('sheet');
  const [sheetInput, setSheetInput] = useState(sheetConfig.spreadsheetId || '');
  const [newSheetTitle, setNewSheetTitle] = useState('Guest Post Outreach Master');
  const [meta, setMeta] = useState<SpreadsheetMetadata | null>(null);
  const [selectedSourceTab, setSelectedSourceTab] = useState(sheetConfig.sourceTabName || '');
  const [selectedWorkingTab, setSelectedWorkingTab] = useState(
    sheetConfig.workingTabName || 'Outreach Master'
  );
  const [pastedText, setPastedText] = useState('');
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (open && sheetConfig.spreadsheetId && !sheetInput) {
      setSheetInput(sheetConfig.spreadsheetId);
    }
  }, [open, sheetConfig.spreadsheetId, sheetInput]);

  if (!open) return null;

  const handleLoadMetadata = async () => {
    if (!accessToken) {
      onRequireSignIn();
      return;
    }
    setBusy(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const loaded = await fetchSpreadsheetMetadata(accessToken, sheetInput);
      setMeta(loaded);
      const nonMasterTab = loaded.tabs.find((t) => {
        const lower = t.title.toLowerCase();
        return (
          !lower.includes('master') &&
          !lower.includes('report') &&
          !lower.includes('final results') &&
          !lower.includes('original data') &&
          !lower.includes('activity')
        );
      });
      const firstTab = nonMasterTab?.title || loaded.tabs[0]?.title || 'Sheet1';
      setSelectedSourceTab(firstTab);
      const masterTab =
        loaded.tabs.find((t) => t.title.toLowerCase().includes('master'))?.title ||
        'Outreach Master';
      setSelectedWorkingTab(masterTab);
      setStatusMsg(`Loaded "${loaded.title}" (${loaded.tabs.length} tab(s) found). Choose tabs and connect below.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load spreadsheet.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateNewSheet = async () => {
    if (!accessToken) {
      await onRequireSignIn();
      return;
    }
    setBusy(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const created = await createOutreachSpreadsheet(accessToken, newSheetTitle);
      setMeta(created);
      setSheetInput(created.spreadsheetId);
      setSelectedSourceTab('Outreach Master');
      setSelectedWorkingTab('Outreach Master');
      await onSheetConnected(created, 'Outreach Master', 'Outreach Master');
      setStatusMsg(`Created and connected spreadsheet "${created.title}".`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to create spreadsheet.');
    } finally {
      setBusy(false);
    }
  };

  const handleConnectOnly = async () => {
    if (!accessToken) {
      await onRequireSignIn();
      return;
    }
    if (!meta) {
      setErrorMsg('Load a Google Sheet first.');
      return;
    }
    setBusy(true);
    setErrorMsg('');
    try {
      await onSheetConnected(meta, selectedWorkingTab, selectedSourceTab || selectedWorkingTab);
      setStatusMsg(`Connected "${meta.title}" (Master tab: ${selectedWorkingTab}).`);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to connect spreadsheet.');
    } finally {
      setBusy(false);
    }
  };

  const handleImportFromSheet = async () => {
    if (!accessToken) {
      await onRequireSignIn();
      return;
    }
    if (!meta || !selectedSourceTab) {
      setErrorMsg('Load a Google Sheet and choose a source tab first.');
      return;
    }
    setBusy(true);
    setErrorMsg('');
    try {
      await onSheetConnected(meta, selectedWorkingTab, selectedSourceTab);
      const importedRows = await readSheetImportRows(
        accessToken,
        meta.spreadsheetId,
        selectedSourceTab
      );
      if (importedRows.length === 0) {
        setStatusMsg(`Connected "${meta.title}", no new URLs found in "${selectedSourceTab}".`);
      } else {
        await onImportUrls(importedRows, `Google Sheet (${selectedSourceTab})`);
        onClose();
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to read Column A.');
    } finally {
      setBusy(false);
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusy(true);
    setErrorMsg('');
    try {
      const importedRows = await parseUploadedSpreadsheet(file);
      if (importedRows.length === 0) {
        setErrorMsg('No URLs found in the uploaded file.');
      } else {
        await onImportUrls(importedRows, `File (${file.name})`);
        onClose();
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to parse file.');
    } finally {
      setBusy(false);
    }
  };

  const handlePasteImport = async () => {
    const urls = pastedText
      .split(/\r?\n|,/)
      .map((u) => u.trim())
      .filter(Boolean);
    if (urls.length === 0) {
      setErrorMsg('Paste at least one website URL.');
      return;
    }
    setBusy(true);
    setErrorMsg('');
    try {
      await onImportUrls(urls, 'Manual Batch Paste');
      setPastedText('');
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Import failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 dark:bg-slate-950/75"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-2xl rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4 dark:border-slate-800">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Import Websites & Sync Google Sheet
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Syncs seamlessly with Outreach Master and Final Results worksheets using column-name mapping.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:text-slate-500 dark:hover:bg-slate-800 dark:hover:text-slate-300"
            aria-label="Close modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="border-b border-slate-200 px-6 pt-3 dark:border-slate-800">
          <div className="flex gap-1">
            <button
              type="button"
              onClick={() => setActiveTab('sheet')}
              className={`border-b-2 px-3 py-2 text-sm font-medium transition-colors whitespace-nowrap ${
                activeTab === 'sheet'
                  ? 'border-blue-700 text-blue-700 dark:border-blue-400 dark:text-blue-400'
                  : 'border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
              }`}
            >
              Google Sheet
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('file')}
              className={`border-b-2 px-3 py-2 text-sm font-medium transition-colors whitespace-nowrap ${
                activeTab === 'file'
                  ? 'border-blue-700 text-blue-700 dark:border-blue-400 dark:text-blue-400'
                  : 'border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
              }`}
            >
              Upload Excel / CSV
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('paste')}
              className={`border-b-2 px-3 py-2 text-sm font-medium transition-colors whitespace-nowrap ${
                activeTab === 'paste'
                  ? 'border-blue-700 text-blue-700 dark:border-blue-400 dark:text-blue-400'
                  : 'border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
              }`}
            >
              Paste URLs
            </button>
          </div>
        </div>

        <div className="p-6">
          {!accessToken && activeTab === 'sheet' && (
            <div className="mb-4 flex items-center justify-between rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900 dark:border-amber-800/80 dark:bg-amber-950/50 dark:text-amber-200">
              <span>Sign in with Google first to connect or create a Google Sheet.</span>
              <button
                type="button"
                onClick={onRequireSignIn}
                className="rounded bg-amber-700 px-3 py-1.5 font-medium text-white hover:bg-amber-800 whitespace-nowrap"
              >
                Connect Google
              </button>
            </div>
          )}

          {activeTab === 'sheet' && (
            <div className="space-y-5">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Connect Existing Google Sheet (URL or Spreadsheet ID)
                </label>
                <div className="mt-1.5 flex gap-2">
                  <input
                    type="text"
                    value={sheetInput}
                    onChange={(e) => setSheetInput(e.target.value)}
                    placeholder="https://docs.google.com/spreadsheets/d/..."
                    className="flex-1 rounded-md border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-blue-500"
                  />
                  <button
                    type="button"
                    disabled={busy || !sheetInput.trim()}
                    onClick={handleLoadMetadata}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 whitespace-nowrap"
                  >
                    <Link2 className="h-4 w-4" />
                    Load Sheet
                  </button>
                </div>
              </div>

              {meta && (
                <div className="space-y-3 rounded-md border border-slate-200 bg-slate-50 p-4 dark:border-slate-800 dark:bg-slate-800/60">
                  <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-400">
                    <span className="font-medium text-slate-900 dark:text-slate-100">{meta.title}</span>
                    <span className="font-mono-tabular">{meta.spreadsheetId}</span>
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                        Import URLs from Column A of Tab
                      </label>
                      <select
                        value={selectedSourceTab}
                        onChange={(e) => setSelectedSourceTab(e.target.value)}
                        className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                      >
                        {meta.tabs.map((t) => (
                          <option key={t.sheetId} value={t.title}>
                            {t.title}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                        Master Working Tab
                      </label>
                      <input
                        type="text"
                        value={selectedWorkingTab}
                        onChange={(e) => setSelectedWorkingTab(e.target.value)}
                        className="mt-1 w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                      />
                    </div>
                  </div>
                  <div className="flex flex-wrap justify-end gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={handleConnectOnly}
                      className="rounded-md border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 whitespace-nowrap"
                    >
                      Connect Sheet Only
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={handleImportFromSheet}
                      className="rounded-md bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
                    >
                      {busy ? 'Importing...' : 'Connect & Import Column A'}
                    </button>
                  </div>
                </div>
              )}

              <div className="border-t border-slate-200 pt-4 dark:border-slate-800">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Or Create a New Agency Google Sheet
                </label>
                <div className="mt-1.5 flex gap-2">
                  <input
                    type="text"
                    value={newSheetTitle}
                    onChange={(e) => setNewSheetTitle(e.target.value)}
                    className="flex-1 rounded-md border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleCreateNewSheet}
                    className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white whitespace-nowrap"
                  >
                    <Plus className="h-4 w-4" />
                    Create Sheet
                  </button>
                </div>
              </div>
            </div>
          )}

          {activeTab === 'file' && (
            <div className="space-y-4">
              <div className="rounded-md border border-dashed border-slate-300 bg-slate-50 p-8 text-center dark:border-slate-700 dark:bg-slate-800/50">
                <FileSpreadsheet className="mx-auto h-8 w-8 text-slate-400 dark:text-slate-500" />
                <p className="mt-2 text-sm font-medium text-slate-900 dark:text-slate-100">
                  Upload .xlsx, .xls, or .csv file
                </p>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  Reads Website URLs plus optional Category/Categories (comma-separated), Country, DA, PA, and Traffic columns. Duplicate domains merge categories automatically.
                </p>
                <label className="mt-4 inline-flex cursor-pointer items-center gap-2 rounded-md bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800">
                  <Upload className="h-4 w-4" />
                  <span>{busy ? 'Reading file...' : 'Choose Spreadsheet File'}</span>
                  <input
                    type="file"
                    accept=".xlsx,.xls,.csv"
                    onChange={handleFileChange}
                    className="hidden"
                    disabled={busy}
                  />
                </label>
              </div>
            </div>
          )}

          {activeTab === 'paste' && (
            <div className="space-y-3">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Paste Website URLs (one per line)
              </label>
              <textarea
                rows={7}
                value={pastedText}
                onChange={(e) => setPastedText(e.target.value)}
                placeholder={'https://www.exampleblog.es\nmarketingdigital.es\nrevista-tech.com'}
                className="w-full rounded-md border border-slate-200 bg-white p-3 font-mono-tabular text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-blue-500"
              />
              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={busy}
                  onClick={handlePasteImport}
                  className="rounded-md bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
                >
                  {busy ? 'Importing...' : 'Normalize & Import URLs'}
                </button>
              </div>
            </div>
          )}

          {statusMsg && (
            <p className="mt-4 text-xs font-medium text-emerald-700 dark:text-emerald-400">{statusMsg}</p>
          )}
          {errorMsg && (
            <p className="mt-4 text-xs font-medium text-rose-700 dark:text-rose-400">{errorMsg}</p>
          )}
        </div>
      </div>
    </div>
  );
};
