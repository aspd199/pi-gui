import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown } from './icons.tsx';

export interface MenuItem {
  id: string;
  label: string;
  hint?: string;
  group?: string;
}

export function MenuSelect({
  label,
  title,
  items,
  value,
  onSelect,
  searchable = false,
  openSignal = 0,
  emptyText = '没有可选项',
}: {
  label: string;
  title: string;
  items: MenuItem[];
  value: string | null;
  onSelect: (id: string) => void;
  searchable?: boolean;
  openSignal?: number;
  emptyText?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (openSignal > 0) setOpen(true);
  }, [openSignal]);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  useEffect(() => {
    if (!open) setQuery('');
  }, [open]);

  const groups = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const buckets = new Map<string, MenuItem[]>();
    for (const item of items) {
      if (needle && !`${item.label} ${item.hint ?? ''}`.toLowerCase().includes(needle)) continue;
      const key = item.group ?? '';
      const bucket = buckets.get(key);
      if (bucket) bucket.push(item);
      else buckets.set(key, [item]);
    }
    return [...buckets.entries()];
  }, [items, query]);

  const current = items.find((item) => item.id === value);
  const shown = current?.label ?? label;

  return (
    <div className="selector" ref={rootRef}>
      <button
        type="button"
        className={'selector-trigger' + (open ? ' is-open' : '')}
        title={current ? shown : title}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="selector-label">{shown}</span>
        <ChevronDown size={12} />
      </button>

      {open && (
        <div className="selector-panel" role="listbox" aria-label={title}>
          {searchable && (
            <input
              autoFocus
              className="selector-search"
              value={query}
              placeholder="搜索…"
              aria-label="搜索选项"
              onChange={(event) => setQuery(event.target.value)}
            />
          )}
          <div className="selector-list">
            {groups.length === 0 && <p className="selector-empty">{emptyText}</p>}
            {groups.map(([group, groupItems]) => (
              <div key={group || '_'} className="selector-group">
                {group && <div className="selector-group-label">{group}</div>}
                {groupItems.map((item) => (
                  <button
                    type="button"
                    role="option"
                    aria-selected={item.id === value}
                    key={item.id}
                    className={'selector-item' + (item.id === value ? ' is-active' : '')}
                    title={item.hint ? `${item.label} · ${item.hint}` : item.label}
                    onClick={() => {
                      onSelect(item.id);
                      setOpen(false);
                    }}
                  >
                    <span className="selector-item-label">{item.label}</span>
                    {item.hint && <span className="selector-item-hint">{item.hint}</span>}
                    {item.id === value && <Check size={13} />}
                  </button>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
