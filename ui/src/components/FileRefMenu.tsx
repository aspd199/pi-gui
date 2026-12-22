import { createContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { FileRefInfo } from '../lib/ipc.ts';
import { useFocusTrap } from '../lib/use-focus-trap.ts';

export interface FileRefActions {
  cwd: string | null;
  inspect: (root: string, target: string) => Promise<FileRefInfo | null>;
  readImage: (root: string, target: string) => Promise<string | null>;
  onInsertPath: (path: string) => void;
  onRenameEntry: (root: string, path: string, name: string) => Promise<string>;
  onDeleteEntry: (root: string, path: string) => Promise<void>;
  onRevealEntry: (root: string, path: string) => Promise<void>;
  onOpenUrl: (url: string) => Promise<void>;
  onNotice: (message: string) => void;
}

export const FileRefContext = createContext<FileRefActions | null>(null);

const MENU_WIDTH = 168;
const MENU_HEIGHT = 200;
const LINK_MENU_HEIGHT = 80;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function ConfirmDelete({
  file,
  busy,
  onCancel,
  onConfirm,
}: {
  file: FileRefInfo;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const cardRef = useFocusTrap<HTMLDivElement>();
  return createPortal(
    <div className="confirm-backdrop" onClick={() => !busy && onCancel()}>
      <div
        className="confirm-card"
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-label={file.isDir ? '将文件夹移至回收站' : '将文件移至回收站'}
        onClick={(event) => event.stopPropagation()}
      >
        <h3 className="confirm-title">移至回收站？</h3>
        <p className="confirm-text">{file.name}</p>
        <p className="confirm-note">
          {file.isDir
            ? '文件夹及其全部内容会移入系统回收站，可在回收站中恢复。'
            : '文件会移入系统回收站，可在回收站中恢复。'}
        </p>
        <div className="confirm-actions">
          <button type="button" className="btn" onClick={onCancel} disabled={busy}>
            取消
          </button>
          <button type="button" className="btn btn-danger" onClick={onConfirm} disabled={busy}>
            移至回收站
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function RenameDialog({
  file,
  value,
  busy,
  onChange,
  onCancel,
  onConfirm,
}: {
  file: FileRefInfo;
  value: string;
  busy: boolean;
  onChange: (value: string) => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const cardRef = useFocusTrap<HTMLDivElement>();
  return createPortal(
    <div className="confirm-backdrop" onClick={() => !busy && onCancel()}>
      <div
        className="confirm-card"
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-label={file.isDir ? '重命名文件夹' : '重命名文件'}
        onClick={(event) => event.stopPropagation()}
      >
        <h3 className="confirm-title">重命名</h3>
        <p className="confirm-text">{file.path}</p>
        <input
          className="confirm-input"
          autoFocus
          value={value}
          disabled={busy}
          aria-label="新名称"
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === 'Enter') {
              event.preventDefault();
              onConfirm();
            }
            if (event.key === 'Escape') {
              event.preventDefault();
              onCancel();
            }
          }}
        />
        <div className="confirm-actions">
          <button type="button" className="btn" onClick={onCancel} disabled={busy}>
            取消
          </button>
          <button type="button" className="btn btn-primary" onClick={onConfirm} disabled={busy}>
            重命名
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export function LinkMenu({
  url,
  x,
  y,
  onOpen,
  onNotice,
  onClose,
}: {
  url: string;
  x: number;
  y: number;
  onOpen: (url: string) => Promise<void>;
  onNotice: (message: string) => void;
  onClose: () => void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDown = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    const close = () => onClose();
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    document.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
    };
  }, [onClose]);

  const copyLink = async () => {
    onClose();
    try {
      await navigator.clipboard.writeText(url);
      onNotice('已复制链接：' + url);
    } catch {
      onNotice('复制链接失败');
    }
  };

  const left = Math.max(8, Math.min(x, window.innerWidth - MENU_WIDTH - 8));
  const top = Math.max(8, Math.min(y, window.innerHeight - LINK_MENU_HEIGHT - 8));

  return createPortal(
    <div
      ref={menuRef}
      className="menu-popup"
      role="menu"
      aria-label="链接操作"
      style={{ top, left, width: MENU_WIDTH }}
    >
      <button
        type="button"
        role="menuitem"
        className="menu-popup-item"
        onClick={() => {
          onClose();
          void onOpen(url);
        }}
      >
        打开链接
      </button>
      <button type="button" role="menuitem" className="menu-popup-item" onClick={() => void copyLink()}>
        复制链接地址
      </button>
    </div>,
    document.body,
  );
}

export function FileRefMenu({
  root,
  file,
  x,
  y,
  actions,
  onClose,
}: {
  root: string;
  file: FileRefInfo;
  x: number;
  y: number;
  actions: FileRefActions;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<'menu' | 'rename' | 'delete'>('menu');
  const [renameValue, setRenameValue] = useState(file.name);
  const [busy, setBusy] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (mode !== 'menu') return;
    const onDown = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    const close = () => onClose();
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    document.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
    };
  }, [mode, onClose]);

  useEffect(() => {
    if (mode !== 'delete') return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [mode, busy, onClose]);

  const copyPath = async () => {
    onClose();
    try {
      await navigator.clipboard.writeText(file.path);
      actions.onNotice('已复制路径：' + file.path);
    } catch {
      actions.onNotice('复制路径失败');
    }
  };

  const reveal = async () => {
    onClose();
    try {
      await actions.onRevealEntry(root, file.path);
    } catch (error) {
      actions.onNotice('打开资源管理器失败：' + messageOf(error));
    }
  };

  const submitRename = async () => {
    if (busy) return;
    const nextName = renameValue.trim();
    if (!nextName) {
      actions.onNotice('名称不能为空');
      return;
    }
    if (nextName === file.name) {
      onClose();
      return;
    }
    setBusy(true);
    try {
      await actions.onRenameEntry(root, file.path, nextName);
      actions.onNotice('已重命名：' + nextName);
      onClose();
    } catch (error) {
      actions.onNotice('重命名失败：' + messageOf(error));
      setBusy(false);
    }
  };

  const submitDelete = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await actions.onDeleteEntry(root, file.path);
      actions.onNotice('已移入回收站：' + file.name);
      onClose();
    } catch (error) {
      actions.onNotice(messageOf(error));
      setBusy(false);
    }
  };

  const left = Math.max(8, Math.min(x, window.innerWidth - MENU_WIDTH - 8));
  const top = Math.max(8, Math.min(y, window.innerHeight - MENU_HEIGHT - 8));

  const menu =
    mode === 'menu' ? (
      <div
        ref={menuRef}
        className="menu-popup"
        role="menu"
        aria-label="文件操作"
        style={{ top, left, width: MENU_WIDTH }}
      >
        {!file.isDir && (
          <button
            type="button"
            role="menuitem"
            className="menu-popup-item"
            onClick={() => {
              onClose();
              actions.onInsertPath(file.path);
            }}
          >
            插入路径引用
          </button>
        )}
        <button type="button" role="menuitem" className="menu-popup-item" onClick={() => void reveal()}>
          在资源管理器中显示
        </button>
        <button
          type="button"
          role="menuitem"
          className="menu-popup-item"
          onClick={() => setMode('rename')}
        >
          重命名
        </button>
        <button type="button" role="menuitem" className="menu-popup-item" onClick={() => void copyPath()}>
          复制路径
        </button>
        <div className="menu-popup-sep" role="separator" />
        <button
          type="button"
          role="menuitem"
          className="menu-popup-item is-danger"
          onClick={() => setMode('delete')}
        >
          删除
        </button>
      </div>
    ) : null;

  return (
    <>
      {menu && createPortal(menu, document.body)}
      {mode === 'rename' && (
        <RenameDialog
          file={file}
          value={renameValue}
          busy={busy}
          onChange={setRenameValue}
          onCancel={onClose}
          onConfirm={() => void submitRename()}
        />
      )}
      {mode === 'delete' && (
        <ConfirmDelete
          file={file}
          busy={busy}
          onCancel={onClose}
          onConfirm={() => void submitDelete()}
        />
      )}
    </>
  );
}
