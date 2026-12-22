import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import type { DirEntry, SessionSummary } from '../lib/ipc.ts';
import { useFocusTrap } from '../lib/use-focus-trap.ts';
import { IconButton } from './IconButton.tsx';
import { ProjectTree } from './ProjectTree.tsx';
import {
  Check,
  ChevronDown,
  ChevronRight,
  FolderPlus,
  Gear,
  More,
  Plus,
  Refresh,
  Search,
  Sort,
  Spinner,
} from './icons.tsx';

export interface Project {
  cwd: string;
  addedAt: number;
}

const MENU_WIDTH = 168;
const MENU_HEIGHT = 112;
const SPLIT_RATIO_MIN = 0.15;
const SPLIT_RATIO_MAX = 0.85;
const MIN_SESSIONS_PX = 96;
const MIN_TREE_PX = 120;

function clampRatio(value: number, height: number): number {
  if (!Number.isFinite(value)) return 0.58;
  if (height <= 0) return Math.min(SPLIT_RATIO_MAX, Math.max(SPLIT_RATIO_MIN, value));
  const low = Math.min(0.8, Math.max(SPLIT_RATIO_MIN, MIN_SESSIONS_PX / height));
  const high = Math.max(low, Math.min(SPLIT_RATIO_MAX, 1 - MIN_TREE_PX / height));
  return Math.min(high, Math.max(low, value));
}

function when(iso: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const diff = Date.now() - date.getTime();
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  return `${Math.floor(hours / 24)} 天前`;
}

function DeleteConfirm({
  session,
  onCancel,
  onConfirm,
}: {
  session: SessionSummary;
  onCancel: () => void;
  onConfirm: (session: SessionSummary) => void;
}) {
  const cardRef = useFocusTrap<HTMLDivElement>();

  return createPortal(
    <div className="confirm-backdrop" onClick={onCancel}>
      <div
        className="confirm-card"
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-label="删除会话"
        onClick={(event) => event.stopPropagation()}
      >
        <h3 className="confirm-title">删除会话？</h3>
        <p className="confirm-text">{sessionTitle(session)}</p>
        <p className="confirm-note">会话文件会从磁盘移除，删除后无法恢复。</p>
        <div className="confirm-actions">
          <button type="button" className="btn" onClick={onCancel}>
            取消
          </button>
          <button type="button" className="btn btn-danger" onClick={() => onConfirm(session)}>
            删除
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function folderName(cwd: string): string {
  const parts = cwd.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? cwd;
}

function sessionTitle(session: SessionSummary): string {
  return session.name || session.preview || '未命名会话';
}

interface Group {
  cwd: string;
  sessions: SessionSummary[];
  latest: number;
}

type SortKey = 'name' | 'date';
type SortDir = 'asc' | 'desc';
type Sort = { key: SortKey; dir: SortDir };

interface MenuState {
  session: SessionSummary;
  top: number;
  left: number;
}

function readSort(): Sort {
  const sort: Sort = { key: 'date', dir: 'desc' };
  try {
    const saved = JSON.parse(localStorage.getItem('ui.session-sort') ?? 'null') as Partial<Sort> | null;
    if (saved?.key === 'name' || saved?.key === 'date') sort.key = saved.key;
    if (saved?.dir === 'asc' || saved?.dir === 'desc') sort.dir = saved.dir;
  } catch {
    // 本地值损坏时用默认排序
  }
  return sort;
}

const EMPTY_RUNNING: ReadonlySet<string> = new Set();

export function SessionList({
  sessions,
  runningIds = EMPTY_RUNNING,
  projects,
  currentId,
  currentCwd,
  loading,
  query,
  onQuery,
  onSelect,
  onNewSession,
  onAddProject,
  onRefresh,
  onRename,
  onDelete,
  onOpenFolder,
  onOpenSettings,
  onListDir,
  onInsertPath,
  onNotice,
  onRenameEntry,
  onDeleteEntry,
  onRevealEntry,
}: {
  sessions: SessionSummary[];
  runningIds?: ReadonlySet<string>;
  projects: Project[];
  currentId: string | null;
  currentCwd: string | null;
  loading: boolean;
  query: string;
  onQuery: (value: string) => void;
  onSelect: (session: SessionSummary) => void;
  onNewSession: (cwd: string) => void;
  onAddProject: () => void;
  onRefresh: () => void;
  onRename: (session: SessionSummary, name: string) => void;
  onDelete: (session: SessionSummary) => void;
  onOpenFolder: (session: SessionSummary) => void;
  onOpenSettings: () => void;
  onListDir: (root: string, dir?: string) => Promise<DirEntry[]>;
  onInsertPath: (path: string) => void;
  onNotice: (message: string) => void;
  onRenameEntry: (root: string, path: string, name: string) => Promise<string>;
  onDeleteEntry: (root: string, path: string) => Promise<void>;
  onRevealEntry: (root: string, path: string) => Promise<void>;
}) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [treeCollapsed, setTreeCollapsed] = useState(
    () => localStorage.getItem('ui.sidebar-tree-collapsed') === '1',
  );
  const [splitRatio, setSplitRatio] = useState(() => {
    const saved = Number(localStorage.getItem('ui.sidebar-split'));
    return Number.isFinite(saved) ? clampRatio(saved, 0) : 0.58;
  });
  const [splitDragging, setSplitDragging] = useState(false);
  const panesRef = useRef<HTMLDivElement>(null);
  const [sort, setSort] = useState<Sort>(readSort);
  const [sortOpen, setSortOpen] = useState(false);
  const sortRef = useRef<HTMLDivElement>(null);

  const [menu, setMenu] = useState<MenuState | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);
  const renameCancelled = useRef(false);
  const [pendingDelete, setPendingDelete] = useState<SessionSummary | null>(null);

  useEffect(() => {
    localStorage.setItem('ui.session-sort', JSON.stringify(sort));
  }, [sort]);

  useEffect(() => {
    localStorage.setItem('ui.sidebar-split', String(splitRatio));
  }, [splitRatio]);

  useEffect(() => {
    localStorage.setItem('ui.sidebar-tree-collapsed', treeCollapsed ? '1' : '0');
  }, [treeCollapsed]);

  useEffect(() => {
    if (!sortOpen) return;
    const onDown = (event: MouseEvent) => {
      if (!sortRef.current?.contains(event.target as Node)) setSortOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSortOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [sortOpen]);

  useEffect(() => {
    if (!menu) return;
    const onDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      // 触发按钮自己负责开关，不能被外部点击逻辑抢先关掉
      if (target?.closest('.session-more')) return;
      if (!target || !menuRef.current?.contains(target)) setMenu(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenu(null);
    };
    // 列表滚动后菜单会被留在原处，直接关闭
    const onScroll = () => setMenu(null);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    document.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onScroll);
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

  const ordered = useMemo(() => {
    const weight = (session: SessionSummary): string | number =>
      sort.key === 'name'
        ? sessionTitle(session)
        : session.modified
          ? new Date(session.modified).getTime()
          : 0;
    return [...sessions].sort((a, b) => {
      const left = weight(a);
      const right = weight(b);
      const result =
        typeof left === 'string' && typeof right === 'string'
          ? left.localeCompare(right, 'zh-Hans-CN')
          : Number(left) - Number(right);
      return sort.dir === 'asc' ? result : -result;
    });
  }, [sessions, sort.key, sort.dir]);

  const groups = useMemo<Group[]>(() => {
    const needle = query.trim().toLowerCase();
    const map = new Map<string, Group>();
    const ensure = (cwd: string, addedAt: number) => {
      let group = map.get(cwd);
      if (!group) {
        group = { cwd, sessions: [], latest: addedAt };
        map.set(cwd, group);
      } else if (addedAt > group.latest) {
        group.latest = addedAt;
      }
      return group;
    };

    for (const project of projects) ensure(project.cwd, project.addedAt);

    for (const session of ordered) {
      const haystack = `${sessionTitle(session)} ${session.cwd}`.toLowerCase();
      if (needle && !haystack.includes(needle)) continue;
      const group = ensure(session.cwd || '未知目录', 0);
      group.sessions.push(session);
      const time = session.modified ? new Date(session.modified).getTime() : 0;
      if (time > group.latest) group.latest = time;
    }

    const list = [...map.values()].filter(
      (group) =>
        !needle || group.sessions.length > 0 || folderName(group.cwd).toLowerCase().includes(needle),
    );
    list.sort((a, b) => {
      if (sort.key === 'name') {
        const result = folderName(a.cwd).localeCompare(folderName(b.cwd), 'zh-Hans-CN');
        return sort.dir === 'asc' ? result : -result;
      }
      return sort.dir === 'asc' ? a.latest - b.latest : b.latest - a.latest;
    });
    return list;
  }, [ordered, projects, query, sort.key, sort.dir]);

  const total = groups.reduce((sum, group) => sum + group.sessions.length, 0);

  const toggleProject = (cwd: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(cwd)) next.delete(cwd);
      else next.add(cwd);
      return next;
    });
  };

  const openMenu = (session: SessionSummary, trigger: HTMLElement) => {
    const rect = trigger.getBoundingClientRect();
    const below = rect.bottom + 4;
    // 靠底部的行向上翻，避免菜单被窗口裁掉
    const top =
      below + MENU_HEIGHT > window.innerHeight - 8
        ? Math.max(8, rect.top - MENU_HEIGHT - 4)
        : below;
    setMenu({
      session,
      top,
      left: Math.max(8, Math.min(rect.right - MENU_WIDTH, window.innerWidth - MENU_WIDTH - 8)),
    });
  };

  const startRename = (session: SessionSummary) => {
    renameCancelled.current = false;
    setRenaming({ id: session.id, value: sessionTitle(session) });
  };

  const commitRename = (session: SessionSummary) => {
    if (renameCancelled.current) {
      renameCancelled.current = false;
      return;
    }
    const value = renaming?.value.trim() ?? '';
    setRenaming(null);
    if (!value || value === sessionTitle(session)) return;
    onRename(session, value);
  };

  const startSplit = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const panes = panesRef.current;
    if (!panes) return;
    const rect = panes.getBoundingClientRect();
    if (rect.height <= 0) return;
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    setSplitDragging(true);
    const onMove = (move: PointerEvent) => {
      setSplitRatio(clampRatio((move.clientY - rect.top) / rect.height, rect.height));
    };
    const stop = () => {
      setSplitDragging(false);
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', stop);
      handle.removeEventListener('pointercancel', stop);
      if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
    };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', stop);
    handle.addEventListener('pointercancel', stop);
  };

  return (
    <aside className="sidebar">
      <div className="sidebar-actions">
        <div>
          <IconButton label="新建项目" onClick={onAddProject}>
            <FolderPlus />
          </IconButton>
          <IconButton label="刷新列表" onClick={onRefresh} disabled={loading}>
            <Refresh />
          </IconButton>
        </div>
        <div>
          <IconButton
            label="搜索会话"
            active={searchOpen}
            onClick={() => {
              setSearchOpen((value) => !value);
              if (searchOpen) onQuery('');
            }}
          >
            <Search />
          </IconButton>

          <div className="sort-menu" ref={sortRef}>
            <IconButton label="排序" active={sortOpen} onClick={() => setSortOpen((value) => !value)}>
              <Sort />
            </IconButton>

            {sortOpen && (
              <div className="sort-panel" role="menu" aria-label="会话排序">
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={sort.key === 'name'}
                  className={'sort-item' + (sort.key === 'name' ? ' is-active' : '')}
                  onClick={() => {
                    setSort((value) => ({ ...value, key: 'name' }));
                    setSortOpen(false);
                  }}
                >
                  <span>名称</span>
                  {sort.key === 'name' && <Check size={13} />}
                </button>
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={sort.key === 'date'}
                  className={'sort-item' + (sort.key === 'date' ? ' is-active' : '')}
                  onClick={() => {
                    setSort((value) => ({ ...value, key: 'date' }));
                    setSortOpen(false);
                  }}
                >
                  <span>日期</span>
                  {sort.key === 'date' && <Check size={13} />}
                </button>

                <div className="sort-sep" role="separator" />

                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={sort.dir === 'asc'}
                  className={'sort-item' + (sort.dir === 'asc' ? ' is-active' : '')}
                  onClick={() => {
                    setSort((value) => ({ ...value, dir: 'asc' }));
                    setSortOpen(false);
                  }}
                >
                  <span>升序</span>
                  {sort.dir === 'asc' && <Check size={13} />}
                </button>
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={sort.dir === 'desc'}
                  className={'sort-item' + (sort.dir === 'desc' ? ' is-active' : '')}
                  onClick={() => {
                    setSort((value) => ({ ...value, dir: 'desc' }));
                    setSortOpen(false);
                  }}
                >
                  <span>降序</span>
                  {sort.dir === 'desc' && <Check size={13} />}
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      <div className={'sidebar-search' + (searchOpen ? ' is-open' : '')}>
        {searchOpen && (
          <input
            autoFocus
            value={query}
            placeholder="搜索标题或目录"
            aria-label="搜索会话"
            onChange={(event) => onQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                onQuery('');
                setSearchOpen(false);
              }
            }}
          />
        )}
      </div>

      <div className={'sidebar-panes' + (splitDragging ? ' is-splitting' : '')} ref={panesRef}>
      <div className="session-list" style={{ flex: treeCollapsed ? '1 1 0' : `${splitRatio} 1 0` }}>
        {loading && groups.length === 0 && <p className="session-list-state">读取中…</p>}
        {!loading && groups.length === 0 && (
          <p className="session-list-state">{query ? '没有匹配的项目或会话' : '还没有项目，点左上角新建'}</p>
        )}

        {groups.map((group) => {
          const open = !collapsed.has(group.cwd);
          return (
            <section
              className={'session-group' + (currentCwd === group.cwd ? ' is-current' : '')}
              key={group.cwd}
            >
              <div className="session-group-head">
                <button
                  type="button"
                  className="session-group-toggle"
                  aria-expanded={open}
                  title={group.cwd}
                  onClick={() => toggleProject(group.cwd)}
                >
                  {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                  <span className="session-group-name">{folderName(group.cwd)}</span>
                  <span className="session-group-count">{group.sessions.length}</span>
                </button>
                <IconButton
                  className="session-group-add"
                  label="在项目中新建会话"
                  onClick={() => onNewSession(group.cwd)}
                >
                  <Plus size={13} />
                </IconButton>
              </div>

              {open && group.sessions.length === 0 && (
                <p className="session-group-empty">还没有会话</p>
              )}

              {open &&
                group.sessions.map((session) => {
                  const editing = renaming !== null && renaming.id === session.id;
                  const running = runningIds.has(session.id);
                  return (
                    <div
                      key={session.id}
                      className={
                        'session' +
                        (session.id === currentId ? ' is-active' : '') +
                        (menu?.session.id === session.id ? ' is-menu-open' : '')
                      }
                      role="button"
                      tabIndex={0}
                      title={`${session.cwd} · ${session.messageCount} 条消息`}
                      aria-current={session.id === currentId || undefined}
                      onClick={() => onSelect(session)}
                      onKeyDown={(event) => {
                        // 内层菜单按钮的按键会冒泡上来，不能当成本行被激活
                        if (event.target !== event.currentTarget) return;
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault();
                          onSelect(session);
                        }
                      }}
                    >
                      {editing && renaming ? (
                        <input
                          className="session-rename"
                          autoFocus
                          value={renaming.value}
                          aria-label="会话名称"
                          onChange={(event) =>
                            setRenaming({ id: session.id, value: event.target.value })
                          }
                          onClick={(event) => event.stopPropagation()}
                          onKeyDown={(event) => {
                            event.stopPropagation();
                            if (event.key === 'Enter') {
                              event.preventDefault();
                              commitRename(session);
                            }
                            if (event.key === 'Escape') {
                              event.preventDefault();
                              renameCancelled.current = true;
                              setRenaming(null);
                            }
                          }}
                          onBlur={() => commitRename(session)}
                        />
                      ) : (
                        <span className="session-title">{sessionTitle(session)}</span>
                      )}
                      {running ? (
                        <span
                          className="session-running"
                          role="status"
                          aria-label="会话正在运行"
                          title="会话正在运行"
                        >
                          <Spinner size={13} />
                        </span>
                      ) : (
                        <span className="session-age">{when(session.modified)}</span>
                      )}
                      <button
                        type="button"
                        className="session-more"
                        aria-label="会话操作"
                        title="会话操作"
                        onClick={(event) => {
                          event.stopPropagation();
                          if (menu && menu.session.id === session.id) {
                            setMenu(null);
                            return;
                          }
                          openMenu(session, event.currentTarget);
                        }}
                      >
                        <More size={14} />
                      </button>
                    </div>
                  );
                })}
            </section>
          );
        })}
      </div>

        {!treeCollapsed && (
          <div
            className="sidebar-split-handle"
            role="separator"
            aria-orientation="horizontal"
            aria-label="调整会话列表与项目目录高度"
            onPointerDown={startSplit}
          />
        )}

        <ProjectTree
          key={currentCwd ?? 'no-cwd'}
          cwd={currentCwd}
          collapsed={treeCollapsed}
          grow={1 - splitRatio}
          onToggleCollapsed={() => setTreeCollapsed((value) => !value)}
          onListDir={onListDir}
          onInsertPath={onInsertPath}
          onNotice={onNotice}
          onRenameEntry={onRenameEntry}
          onDeleteEntry={onDeleteEntry}
          onRevealEntry={onRevealEntry}
        />
      </div>

      <footer className="sidebar-footer">
        <span>{total} 个会话</span>
        <span className="sidebar-footer-end">
          <span className="sidebar-footer-note">由 pi 管理</span>
          <button
            type="button"
            className="sidebar-gear"
            aria-label="设置"
            title="设置"
            onClick={onOpenSettings}
          >
            <Gear size={14} />
          </button>
        </span>
      </footer>

      {menu &&
        createPortal(
          <div
            className="menu-popup"
            ref={menuRef}
            role="menu"
            aria-label="会话操作"
            style={{ top: menu.top, left: menu.left, width: MENU_WIDTH }}
          >
            <button
              type="button"
              role="menuitem"
              className="menu-popup-item"
              autoFocus
              onClick={() => {
                const target = menu.session;
                setMenu(null);
                onOpenFolder(target);
              }}
            >
              打开文件夹
            </button>
            <button
              type="button"
              role="menuitem"
              className="menu-popup-item"
              onClick={() => {
                const target = menu.session;
                setMenu(null);
                startRename(target);
              }}
            >
              重命名
            </button>
            <div className="menu-popup-sep" role="separator" />
            <button
              type="button"
              role="menuitem"
              className="menu-popup-item is-danger"
              onClick={() => {
                const target = menu.session;
                setMenu(null);
                setPendingDelete(target);
              }}
            >
              删除会话
            </button>
          </div>,
          document.body,
        )}

      {pendingDelete && (
        <DeleteConfirm
          session={pendingDelete}
          onCancel={() => setPendingDelete(null)}
          onConfirm={(session) => {
            setPendingDelete(null);
            onDelete(session);
          }}
        />
      )}
    </aside>
  );
}
