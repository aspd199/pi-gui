import { useState, type ReactNode } from 'react';

export function FieldRow({
  label,
  hint,
  disabled,
  marked,
  children,
}: {
  label: string;
  hint?: string;
  disabled?: boolean;
  marked?: string;
  children: ReactNode;
}) {
  return (
    <div className={`setting-row${disabled ? ' is-disabled' : ''}`}>
      <div className="setting-label">
        <span className="setting-name">{label}</span>
        {hint && <span className="setting-hint">{hint}</span>}
      </div>
      <div className="setting-control">
        {marked && <span className="setting-mark">{marked}</span>}
        {children}
      </div>
    </div>
  );
}

export function Section({
  title,
  note,
  children,
}: {
  title: string;
  note?: string;
  children: ReactNode;
}) {
  return (
    <section className="settings-section">
      <header className="settings-section-head">
        <h3>{title}</h3>
        {note && <p>{note}</p>}
      </header>
      <div className="settings-rows">{children}</div>
    </section>
  );
}

export function Toggle({
  value,
  onChange,
  disabled,
}: {
  value: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={value}
      className={`switch${value ? ' is-on' : ''}`}
      disabled={disabled}
      onClick={() => onChange(!value)}
    >
      <span className="switch-knob" />
    </button>
  );
}

export function Select({
  value,
  options,
  onChange,
  disabled,
  emptyLabel = '默认',
}: {
  value: string | null;
  options: Array<{ value: string; label: string }>;
  onChange: (next: string) => void;
  disabled?: boolean;
  emptyLabel?: string;
}) {
  return (
    <select
      className="setting-select"
      value={value ?? ''}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
    >
      {value === null && <option value="">{emptyLabel}</option>}
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

/**
 * 文本输入用本地草稿，失焦或回车才提交。
 * 逐键提交会导致每次按键都写一次配置文件并重新拉取快照。
 */
export function TextInput({
  value,
  placeholder,
  onChange,
  disabled,
}: {
  value: string | null;
  placeholder?: string;
  onChange: (next: string) => void;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);

  const commit = () => {
    if (draft === null) return;
    const next = draft.trim();
    setDraft(null);
    if (next !== (value ?? '')) onChange(next);
  };

  return (
    <input
      type="text"
      className="setting-input"
      value={draft ?? value ?? ''}
      placeholder={placeholder}
      disabled={disabled}
      spellCheck={false}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          commit();
        }
        if (event.key === 'Escape' && draft !== null) {
          event.preventDefault();
          setDraft(null);
        }
      }}
    />
  );
}

export function NumberInput({
  value,
  placeholder,
  onChange,
  disabled,
}: {
  value: number | null;
  placeholder?: string;
  onChange: (next: number | null) => void;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);

  const commit = () => {
    if (draft === null) return;
    const raw = draft.trim();
    setDraft(null);
    if (raw === '') {
      if (value !== null) onChange(null);
      return;
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return;
    if (parsed !== value) onChange(parsed);
  };

  return (
    <input
      type="number"
      className="setting-input is-number"
      value={draft ?? (value ?? '')}
      placeholder={placeholder}
      disabled={disabled}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          commit();
        }
        if (event.key === 'Escape' && draft !== null) {
          event.preventDefault();
          setDraft(null);
        }
      }}
    />
  );
}

/**
 * defaultTools 的语义是前缀表达式：`+name` 追加、`-name` 排除、纯名字替换整个默认集。
 * 输入框强制补 `+`，避免用户写一个裸名字把 read/bash/edit/write 全部关掉。
 */
export function ToolTags({
  value,
  onChange,
  disabled,
}: {
  value: string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState('');

  const commit = () => {
    const raw = draft.trim();
    if (!raw) return;
    const normalized = /^[+-]/.test(raw) ? raw : `+${raw}`;
    setDraft('');
    if (value.includes(normalized)) return;
    onChange([...value, normalized]);
  };

  return (
    <div className={`setting-tags${disabled ? ' is-disabled' : ''}`}>
      {value.map((item) => (
        <span key={item} className="setting-tag">
          <code>{item}</code>
          <button
            type="button"
            aria-label={`移除 ${item}`}
            disabled={disabled}
            onClick={() => onChange(value.filter((entry) => entry !== item))}
          >
            ×
          </button>
        </span>
      ))}
      <input
        className="setting-tag-input"
        value={draft}
        placeholder={value.length ? '' : '工具名'}
        disabled={disabled}
        spellCheck={false}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ',') {
            event.preventDefault();
            commit();
          }
          if (event.key === 'Backspace' && !draft && value.length) {
            onChange(value.slice(0, -1));
          }
        }}
        onBlur={commit}
      />
    </div>
  );
}
