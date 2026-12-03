import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useFocusTrap } from '../lib/use-focus-trap.ts';

export interface PickItem {
  id: string;
  label: string;
  hint?: string;
  depth?: number;
  current?: boolean;
  disabled?: boolean;
}

interface PickerProps {
  title: string;
  note?: string;
  items: PickItem[];
  onPick: (item: PickItem) => void;
  onClose: () => void;
}

export function Picker({ title, note, items, onPick, onClose }: PickerProps) {
  const [index, setIndex] = useState(0);
  const listRef = useRef<HTMLDivElement | null>(null);
  // 焦点移进对话框并锁住 Tab，避免选着选着跑到背景控件上
  const cardRef = useFocusTrap<HTMLDivElement>();

  useEffect(() => {
    setIndex(0);
  }, [items]);

  useEffect(() => {
    const node = listRef.current?.querySelector<HTMLElement>('.picker-item.is-active');
    node?.scrollIntoView({ block: 'nearest' });
  }, [index]);

  const move = useCallback(
    (delta: number) => {
      if (items.length === 0) return;
      setIndex((value) => {
        let next = value;
        for (let step = 0; step < items.length; step += 1) {
          next = (next + delta + items.length) % items.length;
          if (!items[next]?.disabled) return next;
        }
        return value;
      });
    },
    [items],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        event.stopPropagation();
        move(1);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        event.stopPropagation();
        move(-1);
        return;
      }
      if (event.key === 'Enter') {
        const item = items[index];
        if (!item || item.disabled) return;
        event.preventDefault();
        event.stopPropagation();
        onPick(item);
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [index, items, move, onClose, onPick]);

  return createPortal(
    <div className="picker-backdrop" onClick={onClose}>
      <div
        className="picker-card"
        ref={cardRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="picker-head">
          <h3 className="picker-title">{title}</h3>
          {note && <span className="picker-note">{note}</span>}
        </div>
        <div className="picker-list" ref={listRef}>
          {items.length === 0 && <div className="picker-empty">没有可选项</div>}
          {items.map((item, i) => (
            <button
              key={item.id}
              type="button"
              className={
                'picker-item' +
                (i === index ? ' is-active' : '') +
                (item.current ? ' is-current' : '') +
                (item.disabled ? ' is-disabled' : '')
              }
              style={{ paddingLeft: 12 + (item.depth ?? 0) * 16 }}
              onMouseEnter={() => {
                if (!item.disabled) setIndex(i);
              }}
              onClick={() => {
                if (!item.disabled) onPick(item);
              }}
            >
              <span className="picker-label">{item.label}</span>
              {item.hint && <span className="picker-hint">{item.hint}</span>}
              {item.current && <span className="picker-badge">当前</span>}
            </button>
          ))}
        </div>
        <div className="picker-foot">上下键选择 · Enter 确认 · Esc 取消</div>
      </div>
    </div>,
    document.body,
  );
}
