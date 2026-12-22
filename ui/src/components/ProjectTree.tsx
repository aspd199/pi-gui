import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { createPortal } from 'react-dom';
import type { DirEntry } from '../lib/ipc.ts';
import { useFocusTrap } from '../lib/use-focus-trap.ts';
import { IconButton } from './IconButton.tsx';
import { ChevronDown, ChevronRight, FileText, FolderOpen, Refresh } from './icons.tsx';

const expandedByRoot = new Map<string, Set<string>>();
const MENU_WIDTH = 172;
const MENU_HEIGHT = 190;
const REFRESH_THROTTLE_MS = 1500;

function folderName(cwd: string): string {
  const parts = cwd.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? cwd;
}

function readExpanded(cwd: string): Set<string> {
  const saved = expandedByRoot.get(cwd);
  return saved ? new Set(saved) : new Set();
}

function saveExpanded(cwd: string, expanded: Set<string>) {
  expandedByRoot.set(cwd, new Set(expanded));
}

function hasPathPrefix(value: string, prefix: string): boolean {
  return value.startsWith(prefix + '/') || value.startsWith(prefix + '\\');
}

function replacePathPrefix(expanded: Set<string>, oldPath: string, newPath: string): Set<string> {
  const next = new Set<string>();
  for (const item of expanded) {
    if (item === oldPath) next.add(newPath);
    else if (hasPathPrefix(item, oldPath)) next.add(newPath + item.slice(oldPath.length));
    else next.add(item);
  }
  return next;
}

function removePathSubtree(expanded: Set<string>, target: string): Set<string> {
  const next = new Set<string>();
  for (const item of expanded) {
    if (item === target || hasPathPrefix(item, target)) continue;
    next.add(item);
  }
  return next;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function DeleteConfirm({
  entry,
  onCancel,
  onConfirm,
}: {
  entry: DirEntry;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const cardRef = useFocusTrap<HTMLDivElement>();
  return createPortal(
    <div className="confirm-backdrop" onClick={onCancel}>
      <div
        className="confirm-card"
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-label={entry.isDir ? '将文件夹移至回收站' : '将文件移至回收站'}
        onClick={(event) => event.stopPropagation()}
      >
        <h3 className="confirm-title">移至回收站？</h3>
        <p className="confirm-text">{entry.name}</p>
        <p className="confirm-note">
          {entry.isDir
            ? '文件夹及其全部内容会移入系统回收站，可在回收站中恢复。'
            : '文件会移入系统回收站，可在回收站中恢复。'}
        </p>
        <div className="confirm-actions">
          <button type="button" className="btn" onClick={onCancel}>
            取消
          </button>
          <button type="button" className="btn btn-danger" onClick={onConfirm}>
            移至回收站
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export function ProjectTree({
  cwd,
  collapsed,
  grow,
  onToggleCollapsed,
  onListDir,
  onInsertPath,
  onNotice,
  onRenameEntry,
  onDeleteEntry,
  onRevealEntry,
}: {
  cwd: string | null;
  collapsed: boolean;
  grow: number;
  onToggleCollapsed: () => void;
  onListDir: (root: string, dir?: string) => Promise<DirEntry[]>;
  onInsertPath: (path: string) => void;
  onNotice: (message: string) => void;
  onRenameEntry: (root: string, path: string, name: string) => Promise<string>;
  onDeleteEntry: (root: string, path: string) => Promise<void>;
  onRevealEntry: (root: string, path: string) => Promise<void>;
}) {
  const [expanded, setExpanded] = useState<Set<string>>(() => (cwd ? readExpanded(cwd) : new Set()));
  const [entries, setEntries] = useState<Map<string, DirEntry[]>>(() => new Map());
  const [loading, setLoading] = useState<Set<string>>(() => new Set());
  const [errors, setErrors] = useState<Map<string, string>>(() => new Map());
  const [menu, setMenu] = useState<{ entry: DirEntry; top: number; left: number } | null>(null);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ entry: DirEntry; value: string } | null>(null);
  const [pendingDelete, setPendingDelete] = useState<DirEntry | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const renameCommitted = useRef(false);
  const lastFocusRefresh = useRef(0);

  const generation = useRef(0);
  const loadingRef = useRef<Set<string>>(new Set());
  const expandedRef = useRef(expanded);
  const mounted = useRef(true);

  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );

  useEffect(() => {
    expandedRef.current = expanded;
  }, [expanded]);

  useEffect(() => {
    setMenu(null);
    setSelectedPath(null);
    setRenaming(null);
    setPendingDelete(null);
  }, [cwd]);

  useEffect(() => {
    if (!menu) return;
    const onDown = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenu(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenu(null);
    };
    const close = () => setMenu(null);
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
  }, [menu]);

  useEffect(() => {
    if (!pendingDelete) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPendingDelete(null);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [pendingDelete]);

  const loadDir = useCallback(
    async (root: string, dir: string, gen = generation.current) => {
      if (loadingRef.current.has(dir)) return;
      loadingRef.current.add(dir);
      setLoading((prev) => new Set(prev).add(dir));
      setErrors((prev) => {
        if (!prev.has(dir)) return prev;
        const next = new Map(prev);
        next.delete(dir);
        return next;
      });
      try {
        const list = await onListDir(root, dir === root ? undefined : dir);
        if (!mounted.current || gen !== generation.current) return;
        setEntries((prev) => new Map(prev).set(dir, list));
      } catch (error) {
        if (!mounted.current || gen !== generation.current) return;
        setErrors((prev) => new Map(prev).set(dir, messageOf(error)));
      } finally {
        if (gen === generation.current) {
          loadingRef.current.delete(dir);
          if (mounted.current) {
            setLoading((prev) => {
              const next = new Set(prev);
              next.delete(dir);
              return next;
            });
          }
        }
      }
    },
    [onListDir],
  );

  const reloadTree = useCallback(
    (dirs: Set<string>, clear: boolean) => {
      if (!cwd) return;
      generation.current += 1;
      const gen = generation.current;
      loadingRef.current.clear();
      if (clear) {
        setEntries(new Map());
        setErrors(new Map());
      }
      setLoading(new Set());
      void loadDir(cwd, cwd, gen);
      for (const dir of dirs) {
        if (dir !== cwd) void loadDir(cwd, dir, gen);
      }
    },
    [cwd, loadDir],
  );

  const refresh = useCallback(() => {
    reloadTree(expandedRef.current, true);
  }, [reloadTree]);

  useEffect(() => {
    if (!cwd || collapsed) return;
    const onFocus = () => {
      const now = Date.now();
      if (now - lastFocusRefresh.current < REFRESH_THROTTLE_MS) return;
      lastFocusRefresh.current = now;
      reloadTree(expandedRef.current, false);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') onFocus();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [cwd, collapsed, reloadTree]);

  const wasCollapsed = useRef(collapsed);
  useEffect(() => {
    if (wasCollapsed.current && !collapsed && cwd) reloadTree(expandedRef.current, false);
    wasCollapsed.current = collapsed;
  }, [collapsed, cwd, reloadTree]);

  useEffect(() => {
    if (!cwd) return;
    generation.current += 1;
    const gen = generation.current;
    loadingRef.current.clear();
    setEntries(new Map());
    setErrors(new Map());
    setLoading(new Set());
    void loadDir(cwd, cwd, gen);
    for (const dir of readExpanded(cwd)) {
      if (dir !== cwd) void loadDir(cwd, dir, gen);
    }
  }, [cwd, loadDir]);

  const toggleDir = (dir: string) => {
    const next = new Set(expandedRef.current);
    if (next.has(dir)) {
      next.delete(dir);
      if (selectedPath && hasPathPrefix(selectedPath, dir)) setSelectedPath(null);
    } else {
      next.add(dir);
      if (cwd && !entries.has(dir) && !loadingRef.current.has(dir)) void loadDir(cwd, dir);
    }
    expandedRef.current = next;
    setExpanded(next);
    if (cwd) saveExpanded(cwd, next);
  };

  const openMenu = (event: ReactMouseEvent, entry: DirEntry) => {
    event.preventDefault();
    event.stopPropagation();
    setSelectedPath(entry.path);
    const left = Math.max(8, Math.min(event.clientX, window.innerWidth - MENU_WIDTH - 8));
    const top = Math.max(8, Math.min(event.clientY, window.innerHeight - MENU_HEIGHT - 8));
    setMenu({ entry, top, left });
  };

  const copyPath = async (path: string) => {
    setMenu(null);
    try {
      await navigator.clipboard.writeText(path);
      onNotice('已复制路径：' + path);
    } catch {
      onNotice('复制路径失败');
    }
  };

  const revealEntry = async (entry: DirEntry) => {
    if (!cwd) return;
    setMenu(null);
    try {
      await onRevealEntry(cwd, entry.path);
    } catch (error) {
      onNotice('打开资源管理器失败：' + messageOf(error));
    }
  };

  const startRename = (entry: DirEntry) => {
    renameCommitted.current = false;
    setMenu(null);
    setRenaming({ entry, value: entry.name });
  };

  const cancelRename = () => {
    renameCommitted.current = true;
    setRenaming(null);
  };

  const submitRename = async (entry: DirEntry, nextName: string) => {
    if (!cwd) return;
    try {
      const newPath = await onRenameEntry(cwd, entry.path, nextName);
      if (selectedPath === entry.path) setSelectedPath(newPath);
      const current = expandedRef.current;
      const next = entry.isDir ? replacePathPrefix(current, entry.path, newPath) : current;
      if (next !== current) {
        expandedRef.current = next;
        setExpanded(next);
        saveExpanded(cwd, next);
      }
      reloadTree(next, false);
      onNotice('已重命名：' + nextName);
    } catch (error) {
      onNotice('重命名失败：' + messageOf(error));
    }
  };

  const commitRename = () => {
    if (renameCommitted.current) return;
    const editing = renaming;
    if (!editing) return;
    renameCommitted.current = true;
    setRenaming(null);
    const nextName = editing.value.trim();
    if (!nextName || nextName === editing.entry.name) return;
    void submitRename(editing.entry, nextName);
  };

  const confirmDelete = async () => {
    const entry = pendingDelete;
    if (!entry || !cwd) return;
    setPendingDelete(null);
    try {
      await onDeleteEntry(cwd, entry.path);
      if (selectedPath === entry.path || (entry.isDir && selectedPath && hasPathPrefix(selectedPath, entry.path))) {
        setSelectedPath(null);
      }
      const current = expandedRef.current;
      const next = entry.isDir ? removePathSubtree(current, entry.path) : current;
      if (next !== current) {
        expandedRef.current = next;
        setExpanded(next);
        saveExpanded(cwd, next);
      }
      reloadTree(next, false);
      onNotice('已移入回收站：' + entry.name);
    } catch (error) {
      onNotice(messageOf(error));
    }
  };

  const renderEntries = (dir: string, depth: number) => {
    const error = errors.get(dir);
    if (error) {
      return (
        <button
          type="button"
          className="project-tree-state is-error"
          style={{ paddingLeft: 10 + depth * 14 }}
          title={error}
          onClick={() => cwd && void loadDir(cwd, dir)}
        >
          读取失败，点此重试
        </button>
      );
    }
    const list = entries.get(dir);
    if (!list) {
      if (loading.has(dir)) {
        return (
          <p className="project-tree-state" style={{ paddingLeft: 10 + depth * 14 }}>
            读取中…
          </p>
        );
      }
      return null;
    }
    if (list.length === 0) {
      return (
        <p className="project-tree-state" style={{ paddingLeft: 10 + depth * 14 }}>
          空目录
        </p>
      );
    }
    return list.map((entry) => {
      const open = entry.isDir && expanded.has(entry.path);
      const editing = renaming?.entry.path === entry.path;
      return (
        <div key={entry.path}>
          {editing && renaming ? (
            <div className="project-row is-editing" style={{ paddingLeft: 8 + depth * 14 }}>
              {entry.isDir ? (
                open ? (
                  <ChevronDown size={12} />
                ) : (
                  <ChevronRight size={12} />
                )
              ) : (
                <span className="project-row-gap" aria-hidden="true" />
              )}
              {entry.isDir ? <FolderOpen size={14} /> : <FileText size={14} />}
              <input
                className="project-row-input"
                autoFocus
                value={renaming.value}
                aria-label="名称"
                onChange={(event) => setRenaming({ entry, value: event.target.value })}
                onKeyDown={(event) => {
                  event.stopPropagation();
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    commitRename();
                  }
                  if (event.key === 'Escape') {
                    event.preventDefault();
                    cancelRename();
                  }
                }}
                onBlur={commitRename}
              />
            </div>
          ) : entry.isDir ? (
            <button
              type="button"
              className={
                'project-row' +
                (entry.hidden ? ' is-hidden' : '') +
                (selectedPath === entry.path ? ' is-selected' : '')
              }
              style={{ paddingLeft: 8 + depth * 14 }}
              aria-expanded={open}
              title={entry.path}
              onClick={() => {
                setSelectedPath(entry.path);
                toggleDir(entry.path);
              }}
              onContextMenu={(event) => openMenu(event, entry)}
            >
              {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              <FolderOpen size={14} />
              <span className="project-row-name">{entry.name}</span>
            </button>
          ) : (
            <button
              type="button"
              className={
                'project-row' +
                (entry.hidden ? ' is-hidden' : '') +
                (selectedPath === entry.path ? ' is-selected' : '')
              }
              style={{ paddingLeft: 8 + depth * 14 }}
              title={`${entry.path}\n单击选中，双击插入路径引用`}
              onClick={() => setSelectedPath(entry.path)}
              onDoubleClick={() => onInsertPath(entry.path)}
              onContextMenu={(event) => openMenu(event, entry)}
            >
              <span className="project-row-gap" aria-hidden="true" />
              <FileText size={14} />
              <span className="project-row-name">{entry.name}</span>
            </button>
          )}
          {entry.isDir && open && renderEntries(entry.path, depth + 1)}
        </div>
      );
    });
  };

  return (
    <>
      <section
        className={'project-pane' + (collapsed ? ' is-collapsed' : '')}
        style={{ flex: collapsed ? '0 0 auto' : `${grow} 1 0` }}
        aria-label="项目目录"
      >
        <div className="project-pane-head">
          <button
            type="button"
            className="project-pane-title"
            aria-expanded={!collapsed}
            title={cwd ?? '打开会话后显示项目目录'}
            onClick={onToggleCollapsed}
          >
            {collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
            <FolderOpen size={14} />
            <span className="project-pane-name">{cwd ? folderName(cwd) : '项目目录'}</span>
          </button>
          <IconButton label="刷新目录" onClick={refresh} disabled={!cwd}>
            <Refresh size={13} />
          </IconButton>
        </div>

        {!collapsed && (
          <div className="project-tree" role="tree" aria-label="项目目录树">
            {!cwd ? (
              <p className="project-tree-state">打开会话后显示项目目录</p>
            ) : (
              renderEntries(cwd, 0)
            )}
          </div>
        )}
      </section>

      {menu &&
        createPortal(
          <div
            ref={menuRef}
            className="menu-popup"
            role="menu"
            aria-label="目录操作"
            style={{ top: menu.top, left: menu.left, width: MENU_WIDTH }}
          >
            {menu.entry.isDir ? (
              <button
                type="button"
                role="menuitem"
                className="menu-popup-item"
                onClick={() => {
                  const path = menu.entry.path;
                  setMenu(null);
                  toggleDir(path);
                }}
              >
                {expanded.has(menu.entry.path) ? '折叠' : '展开'}
              </button>
            ) : (
              <button
                type="button"
                role="menuitem"
                className="menu-popup-item"
                onClick={() => {
                  const path = menu.entry.path;
                  setMenu(null);
                  onInsertPath(path);
                }}
              >
                插入路径引用
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              className="menu-popup-item"
              onClick={() => void revealEntry(menu.entry)}
            >
              在资源管理器中显示
            </button>
            <button
              type="button"
              role="menuitem"
              className="menu-popup-item"
              onClick={() => startRename(menu.entry)}
            >
              重命名
            </button>
            <button
              type="button"
              role="menuitem"
              className="menu-popup-item"
              onClick={() => void copyPath(menu.entry.path)}
            >
              复制路径
            </button>
            <div className="menu-popup-sep" role="separator" />
            <button
              type="button"
              role="menuitem"
              className="menu-popup-item is-danger"
              onClick={() => {
                const entry = menu.entry;
                setMenu(null);
                setPendingDelete(entry);
              }}
            >
              删除
            </button>
          </div>,
          document.body,
        )}

      {pendingDelete && (
        <DeleteConfirm
          entry={pendingDelete}
          onCancel={() => setPendingDelete(null)}
          onConfirm={() => void confirmDelete()}
        />
      )}
    </>
  );
}
