import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Plus, Tag, X } from 'lucide-react';
import {
  CANONICAL_RESEARCH_CATEGORIES,
  getSiteCategories,
  mergeCategories,
  parseCategories,
} from '../shared/researchCategories.ts';
import type { WebsiteRow } from '../shared/types.ts';

interface CategoryTagsProps {
  site: Pick<WebsiteRow, 'category' | 'categories'>;
  maxVisible?: number;
  onEditClick?: () => void;
}

export const CategoryTags: React.FC<CategoryTagsProps> = ({
  site,
  maxVisible = 6,
  onEditClick,
}) => {
  const cats = getSiteCategories(site);

  if (cats.length === 0) {
    return (
      <div className="flex flex-wrap items-center gap-1">
        <span className="text-xs text-amber-700 dark:text-amber-400">Unknown</span>
        {onEditClick && (
          <button
            type="button"
            onClick={onEditClick}
            className="inline-flex items-center rounded border border-dashed border-slate-300 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 hover:border-blue-600 hover:text-blue-700 dark:border-slate-700 dark:text-slate-400 dark:hover:border-blue-500 dark:hover:text-blue-400"
            title="Add categories"
          >
            + Add
          </button>
        )}
      </div>
    );
  }

  const visible = cats.slice(0, maxVisible);
  const overflowCount = cats.length - visible.length;

  return (
    <div className="flex flex-wrap items-center gap-1">
      {visible.map((cat, idx) => (
        <span
          key={cat}
          className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[11px] font-medium leading-tight whitespace-nowrap ${
            idx === 0
              ? 'border-blue-200 bg-blue-50 text-blue-800 dark:border-blue-800/80 dark:bg-blue-950/50 dark:text-blue-300'
              : 'border-slate-200 bg-slate-100 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
          }`}
          title={idx === 0 ? `Primary Category: ${cat}` : `Secondary Category: ${cat}`}
        >
          {cat}
        </span>
      ))}
      {overflowCount > 0 && (
        <span
          className="inline-flex items-center rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[11px] font-medium text-slate-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400"
          title={cats.slice(maxVisible).join(', ')}
        >
          +{overflowCount}
        </span>
      )}
      {onEditClick && (
        <button
          type="button"
          onClick={onEditClick}
          className="inline-flex items-center rounded border border-transparent px-1 py-0.5 text-[10px] font-medium text-slate-400 hover:border-slate-200 hover:bg-slate-50 hover:text-blue-700 dark:text-slate-500 dark:hover:border-slate-700 dark:hover:bg-slate-800 dark:hover:text-blue-400"
          title="Edit categories"
          aria-label="Edit categories"
        >
          <Plus className="h-3 w-3" />
        </button>
      )}
    </div>
  );
};

interface MultiCategoryFilterProps {
  sites: WebsiteRow[];
  selectedCategories: string[];
  matchMode: 'any' | 'all';
  onChangeSelected: (next: string[]) => void;
  onChangeMatchMode: (mode: 'any' | 'all') => void;
}

export const MultiCategoryFilter: React.FC<MultiCategoryFilterProps> = ({
  sites,
  selectedCategories,
  matchMode,
  onChangeSelected,
  onChangeMatchMode,
}) => {
  const [open, setOpen] = useState(false);
  const [filterText, setFilterText] = useState('');
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [open]);

  const { allOptions, counts } = useMemo(() => {
    const countMap = new Map<string, number>();
    const optionSet = new Set<string>(CANONICAL_RESEARCH_CATEGORIES);
    let unknownCount = 0;

    for (const site of sites) {
      const cats = getSiteCategories(site);
      if (cats.length === 0) {
        unknownCount++;
      } else {
        for (const cat of cats) {
          optionSet.add(cat);
          countMap.set(cat, (countMap.get(cat) || 0) + 1);
        }
      }
    }
    countMap.set('Unknown', unknownCount);

    const options = Array.from(optionSet);
    options.push('Unknown');
    return { allOptions: options, counts: countMap };
  }, [sites]);

  const visibleOptions = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return allOptions;
    return allOptions.filter((opt) => opt.toLowerCase().includes(q));
  }, [allOptions, filterText]);

  const toggleCategory = (cat: string) => {
    const exists = selectedCategories.includes(cat);
    if (exists) {
      onChangeSelected(selectedCategories.filter((c) => c !== cat));
    } else {
      onChangeSelected([...selectedCategories, cat]);
    }
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={`flex w-full items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-xs transition-colors whitespace-nowrap ${
          selectedCategories.length > 0
            ? 'border-blue-600 bg-blue-50 font-medium text-blue-800 dark:border-blue-500 dark:bg-blue-950/60 dark:text-blue-300'
            : 'border-slate-200 bg-white text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800'
        }`}
        aria-expanded={open}
        aria-label="Filter by categories"
      >
        <span className="inline-flex items-center gap-1.5 truncate">
          <Tag className="h-3.5 w-3.5 shrink-0" />
          {selectedCategories.length === 0
            ? 'All Categories'
            : selectedCategories.length === 1
              ? selectedCategories[0]
              : `${selectedCategories.length} Categories (${matchMode.toUpperCase()})`}
        </span>
        <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-70" />
      </button>

      {open && (
        <div className="absolute right-0 z-40 mt-1.5 w-72 rounded-lg border border-slate-200 bg-white p-3 shadow-lg dark:border-slate-700 dark:bg-slate-900">
          <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-2 dark:border-slate-800">
            <div className="flex items-center gap-1 rounded border border-slate-200 bg-slate-50 p-0.5 text-[11px] dark:border-slate-700 dark:bg-slate-800">
              <button
                type="button"
                onClick={() => onChangeMatchMode('any')}
                className={`rounded px-2 py-0.5 font-medium ${
                  matchMode === 'any'
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-slate-100'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                }`}
              >
                Match ANY
              </button>
              <button
                type="button"
                onClick={() => onChangeMatchMode('all')}
                className={`rounded px-2 py-0.5 font-medium ${
                  matchMode === 'all'
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-slate-100'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                }`}
              >
                Match ALL
              </button>
            </div>
            {selectedCategories.length > 0 && (
              <button
                type="button"
                onClick={() => onChangeSelected([])}
                className="text-[11px] font-medium text-rose-700 hover:underline dark:text-rose-400"
              >
                Clear ({selectedCategories.length})
              </button>
            )}
          </div>

          <input
            type="text"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder="Find category..."
            className="mt-2 w-full rounded border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-blue-500"
          />

          <div className="mt-2 max-h-56 space-y-0.5 overflow-y-auto pr-1">
            {visibleOptions.map((cat) => {
              const checked = selectedCategories.includes(cat);
              const count = counts.get(cat) || 0;
              return (
                <label
                  key={cat}
                  className={`flex cursor-pointer items-center justify-between rounded px-2 py-1.5 text-xs ${
                    checked
                      ? 'bg-blue-50 text-blue-900 dark:bg-blue-950/60 dark:text-blue-200'
                      : 'text-slate-700 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-800'
                  }`}
                >
                  <span className="flex items-center gap-2 truncate">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleCategory(cat)}
                      className="h-3.5 w-3.5 rounded border-slate-300 bg-white text-blue-700 focus:ring-blue-600 dark:border-slate-600 dark:bg-slate-950"
                    />
                    <span className="truncate">{cat}</span>
                  </span>
                  <span className="font-mono-tabular text-[11px] text-slate-400 dark:text-slate-500">
                    {count}
                  </span>
                </label>
              );
            })}
            {visibleOptions.length === 0 && (
              <p className="py-3 text-center text-xs text-slate-400 dark:text-slate-500">
                No matching categories
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

interface CategoryTagEditorProps {
  categories: string[];
  onChange: (next: string[]) => void;
}

export const CategoryTagEditor: React.FC<CategoryTagEditorProps> = ({
  categories,
  onChange,
}) => {
  const [inputVal, setInputVal] = useState('');

  const addFromInput = (raw: string) => {
    const parsed = parseCategories(raw, { canonicalOnly: false });
    if (parsed.length === 0) return;
    onChange(mergeCategories(categories, parsed, { canonicalOnly: false }));
    setInputVal('');
  };

  const removeCategory = (cat: string) => {
    onChange(categories.filter((c) => c.toLowerCase() !== cat.toLowerCase()));
  };

  const availableSuggestions = CANONICAL_RESEARCH_CATEGORIES.filter(
    (c) =>
      c !== 'General' &&
      !categories.some((existing) => existing.toLowerCase() === c.toLowerCase())
  );

  return (
    <div className="space-y-2.5">
      <div className="flex min-h-[38px] flex-wrap items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50/70 p-2 dark:border-slate-700 dark:bg-slate-800/60">
        {categories.length === 0 ? (
          <span className="text-xs text-slate-400 dark:text-slate-500">
            No categories assigned yet (shows as Unknown). Add below.
          </span>
        ) : (
          categories.map((cat, idx) => (
            <span
              key={cat}
              className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-xs font-medium ${
                idx === 0
                  ? 'border-blue-200 bg-blue-50 text-blue-800 dark:border-blue-800/80 dark:bg-blue-950/50 dark:text-blue-300'
                  : 'border-slate-200 bg-white text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200'
              }`}
            >
              {idx === 0 && (
                <span className="text-[10px] font-semibold uppercase text-blue-600 dark:text-blue-400">
                  Primary:
                </span>
              )}
              <span>{cat}</span>
              <button
                type="button"
                onClick={() => removeCategory(cat)}
                className="ml-0.5 rounded p-0.5 text-slate-400 hover:bg-slate-200/70 hover:text-rose-700 dark:text-slate-500 dark:hover:bg-slate-700 dark:hover:text-rose-400"
                aria-label={`Remove ${cat}`}
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))
        )}
      </div>

      <div className="flex gap-2">
        <input
          type="text"
          value={inputVal}
          onChange={(e) => setInputVal(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              addFromInput(inputVal);
            }
          }}
          placeholder="Add category or comma-separated tags (e.g. Finance, SaaS)..."
          className="flex-1 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-blue-500"
        />
        <button
          type="button"
          onClick={() => addFromInput(inputVal)}
          disabled={!inputVal.trim()}
          className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
        >
          <Plus className="h-3.5 w-3.5" />
          Add
        </button>
      </div>

      {availableSuggestions.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {availableSuggestions.slice(0, 12).map((suggestion) => (
            <button
              key={suggestion}
              type="button"
              onClick={() => addFromInput(suggestion)}
              className="rounded border border-slate-200 bg-white px-2 py-0.5 text-[11px] text-slate-600 hover:border-blue-300 hover:bg-blue-50 hover:text-blue-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:border-blue-700 dark:hover:bg-blue-950/60 dark:hover:text-blue-300"
            >
              + {suggestion}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
