import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type {
  BridgeClient,
  ConfigScope,
  ConfigSnapshot,
  ConfigWriteResult,
  ModelInfo,
} from '../../lib/ipc.ts';
import { useFocusTrap } from '../../lib/use-focus-trap.ts';
import {
  AdvancedSection,
  ContextSection,
  ModelSection,
  NetworkSection,
  ResourceSection,
  type SectionProps,
} from './sections.tsx';

const SECTIONS = [
  { key: 'model', label: '模型与工具' },
  { key: 'context', label: '上下文' },
  { key: 'network', label: '连接与安全' },
  { key: 'resource', label: '扩展与技能' },
  { key: 'advanced', label: '其它设置' },
] as const;

type SectionKey = (typeof SECTIONS)[number]['key'];

function describeError(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  return text.replace(/^[A-Z_]+:\s*/, '') || text;
}

export function SettingsDialog({
  client,
  cwd,
  models,
  onClose,
}: {
  client: BridgeClient;
  cwd: string | null;
  models: ModelInfo[];
  onClose: () => void;
}) {
  const panelRef = useFocusTrap<HTMLDivElement>();
  const [snapshot, setSnapshot] = useState<ConfigSnapshot | null>(null);
  const [section, setSection] = useState<SectionKey>('model');
  const [scope, setScope] = useState<ConfigScope>('global');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const next = await client.request<ConfigSnapshot>('config_read', { cwd });
      setSnapshot(next);
      setError(null);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setLoading(false);
    }
  }, [client, cwd]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(
    () => () => {
      if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    },
    [],
  );

  const flash = (message: string) => {
    setToast(message);
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2400);
  };

  const write = useCallback(
    async (patch: Record<string, unknown>, label: string) => {
      if (!snapshot) return;
      const base = scope === 'project' ? snapshot.settings.project?.sha256 ?? null : snapshot.settings.global.sha256;
      setSaving(label);
      try {
        await client.request<ConfigWriteResult>('config_write', {
          scope,
          file: 'settings',
          cwd,
          patch,
          base,
        });
        const next = await client.request<ConfigSnapshot>('config_read', { cwd });
        setSnapshot(next);
        setError(null);
        flash(`${label}已保存`);
      } catch (err) {
        setError(describeError(err));
        await load();
      } finally {
        setSaving(null);
      }
    },
    [client, cwd, load, scope, snapshot],
  );

  const saveDoc = useCallback(
    async (doc: Record<string, unknown>) => {
      if (!snapshot) return;
      const base = scope === 'project' ? snapshot.settings.project?.sha256 ?? null : snapshot.settings.global.sha256;
      setSaving('文本');
      try {
        await client.request<ConfigWriteResult>('config_write', {
          scope,
          file: 'settings',
          cwd,
          doc,
          base,
        });
        const next = await client.request<ConfigSnapshot>('config_read', { cwd });
        setSnapshot(next);
        setError(null);
        flash('文件已写入');
      } catch (err) {
        setError(describeError(err));
        await load();
      } finally {
        setSaving(null);
      }
    },
    [client, cwd, load, scope, snapshot],
  );

  const reveal = useCallback(
    async (target: 'agent' | 'project') => {
      try {
        await client.request('config_reveal', { target, cwd });
      } catch (err) {
        setError(describeError(err));
      }
    },
    [client, cwd],
  );

  const values = snapshot?.settings.effective ?? {};
  // 文本区改的是"当前作用域的整个文件"，不能拿合并后的值去覆盖单个文件
  const fileDoc =
    scope === 'project'
      ? snapshot?.settings.project?.doc ?? null
      : snapshot?.settings.global.doc ?? null;
  const shared: SectionProps | null = snapshot
    ? {
        scope,
        values,
        defaults: snapshot.defaults ?? {},
        fileDoc,
        agentDir: snapshot.agentDir,
        resources: snapshot.resources,
        providers: Array.from(new Set(models.map((item) => item.provider))),
        models,
        saving,
        onSave: (patch, label) => void write(patch, label),
        onSaveDoc: (doc) => void saveDoc(doc),
        onReveal: (target) => void reveal(target),
      }
    : null;

  return createPortal(
    <div className="settings-backdrop" onClick={onClose}>
      <div
        className="settings-panel"
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="设置"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="settings-head">
          <h2>设置</h2>
          <div className="settings-scope" role="group" aria-label="写入位置">
            <button
              type="button"
              className={`settings-scope-btn${scope === 'global' ? ' is-active' : ''}`}
              onClick={() => setScope('global')}
            >
              用户级
            </button>
            <button
              type="button"
              className={`settings-scope-btn${scope === 'project' ? ' is-active' : ''}`}
              disabled={!cwd}
              title={cwd ? `写入 ${cwd}/.pi/settings.json` : '打开一个会话后才能写入项目级'}
              onClick={() => setScope('project')}
            >
              项目级
            </button>
          </div>
          <button type="button" className="settings-close" aria-label="关闭" onClick={onClose}>
            ×
          </button>
        </header>

        <div className="settings-body">
          <nav className="settings-nav" aria-label="设置分类">
            {SECTIONS.map((item) => (
              <button
                key={item.key}
                type="button"
                className={`settings-nav-item${section === item.key ? ' is-active' : ''}`}
                onClick={() => setSection(item.key)}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <div className="settings-content">
            {error && (
              <div className="settings-banner is-error">
                <span>{error}</span>
                <button type="button" className="btn" onClick={() => void load()}>
                  重新加载
                </button>
              </div>
            )}
            {loading && !shared ? (
              <div className="settings-empty">读取配置中…</div>
            ) : shared ? (
              <>
                {section === 'model' && <ModelSection {...shared} />}
                {section === 'context' && <ContextSection {...shared} />}
                {section === 'network' && <NetworkSection {...shared} />}
                {section === 'resource' && <ResourceSection {...shared} />}
                {section === 'advanced' && <AdvancedSection {...shared} />}
              </>
            ) : (
              <div className="settings-empty">无法读取配置</div>
            )}
          </div>
        </div>

        <footer className="settings-foot">
          <span className="settings-path" title={snapshot?.settings.global.path ?? ''}>
            {scope === 'project'
              ? snapshot?.settings.project
                ? snapshot.settings.project.exists
                  ? snapshot.settings.project.path
                  : `${snapshot.settings.project.path}（尚未创建）`
                : '项目级文件尚未创建'
              : snapshot?.settings.global.path ?? ''}
          </span>
          {toast && <span className="settings-toast">{toast}</span>}
        </footer>
      </div>
    </div>,
    document.body,
  );
}
