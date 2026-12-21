import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Method, isOutcomeUnknown } from '../../lib/ipc.ts';
import type {
  BridgeClient,
  BridgeStatus,
  ConfigRevealTarget,
  ConfigScope,
  ConfigSnapshot,
  ConfigWriteResult,
  EnvReport,
  ModelInfo,
  UpdateInfo,
} from '../../lib/ipc.ts';
import type { ExtensionIssue } from '../panels/SessionPanel.tsx';
import { useFocusTrap } from '../../lib/use-focus-trap.ts';
import { DiagnosticsSection } from './DiagnosticsSection.tsx';
import { SystemSection } from './SystemSection.tsx';
import {
  AdvancedSection,
  ContextSection,
  ModelSection,
  NetworkSection,
  ResourceSection,
  type SectionProps,
} from './sections.tsx';
import { NAV_SECTIONS, type SectionKey } from './fields.ts';

function describeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function SettingsDialog({
  client,
  cwd,
  models,
  bridge,
  env,
  guiVersion,
  update,
  issues,
  onClose,
}: {
  client: BridgeClient;
  cwd: string | null;
  models: ModelInfo[];
  bridge: BridgeStatus | null;
  env: EnvReport | null;
  guiVersion: string | null;
  update: UpdateInfo | null;
  issues: ExtensionIssue[];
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
      const next = await client.request<ConfigSnapshot>(Method.CONFIG_READ, { cwd });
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
        await client.request<ConfigWriteResult>(Method.CONFIG_WRITE, {
          scope,
          file: 'settings',
          cwd,
          patch,
          base,
        });
        const next = await client.request<ConfigSnapshot>(Method.CONFIG_READ, { cwd });
        setSnapshot(next);
        setError(null);
        flash(`${label}已保存`);
      } catch (err) {
        await load();
        setError(
          isOutcomeUnknown(err) ? '写入结果未知，已重新读取配置确认' : describeError(err),
        );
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
        await client.request<ConfigWriteResult>(Method.CONFIG_WRITE, {
          scope,
          file: 'settings',
          cwd,
          doc,
          base,
        });
        const next = await client.request<ConfigSnapshot>(Method.CONFIG_READ, { cwd });
        setSnapshot(next);
        setError(null);
        flash('文件已写入');
      } catch (err) {
        await load();
        setError(
          isOutcomeUnknown(err) ? '写入结果未知，已重新读取配置确认' : describeError(err),
        );
      } finally {
        setSaving(null);
      }
    },
    [client, cwd, load, scope, snapshot],
  );

  const reveal = useCallback(
    async (target: ConfigRevealTarget) => {
      try {
        await client.request(Method.CONFIG_REVEAL, { target, cwd });
      } catch (err) {
        setError(describeError(err));
      }
    },
    [client, cwd],
  );

  const toggleLog = useCallback(
    async (enabled: boolean) => {
      setSaving('日志');
      try {
        await client.request(Method.GUI_CONFIG_WRITE, { patch: { log: { enabled } } });
        const next = await client.request<ConfigSnapshot>(Method.CONFIG_READ, { cwd });
        setSnapshot(next);
        setError(null);
        flash(enabled ? '日志已启用' : '日志已停用');
      } catch (err) {
        await load();
        setError(isOutcomeUnknown(err) ? '写入结果未知，已重新读取配置确认' : describeError(err));
      } finally {
        setSaving(null);
      }
    },
    [client, cwd, load],
  );

  const scopedFile = snapshot
    ? scope === 'project'
      ? snapshot.settings.project
      : snapshot.settings.global
    : null;
  const fileError = scopedFile?.error ?? null;
  const scopeMissing = snapshot !== null && scope === 'project' && scopedFile === null;
  // 解析失败时 doc 为 null，此时不渲染表单，只显示 fileError
  const values = scopedFile?.doc ?? {};
  const shared: SectionProps | null =
    snapshot && !fileError && !scopeMissing
      ? {
          scope,
          values,
          effective: snapshot.settings.effective,
          sources: snapshot.settings.sources,
          defaults: snapshot.defaults,
          schema: snapshot.schema,
          fileExists: scopedFile?.exists ?? false,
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
            {NAV_SECTIONS.map((item) => (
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
            {fileError && (
              <div className="settings-banner is-error">
                <span>配置文件无法读取：{fileError}</span>
                <button type="button" className="btn" onClick={() => void load()}>
                  重新加载
                </button>
              </div>
            )}
            {section === 'system' ? (
              <SystemSection client={client} cwd={cwd} onSaved={(label) => flash(`${label}已保存`)} />
            ) : section === 'diagnostics' ? (
              snapshot ? (
                <DiagnosticsSection
                  snapshot={snapshot}
                  bridge={bridge}
                  env={env}
                  guiVersion={guiVersion}
                  update={update}
                  issues={issues}
                  logBusy={saving === '日志'}
                  onReveal={(target) => void reveal(target)}
                  onToggleLog={(enabled) => void toggleLog(enabled)}
                />
              ) : (
                <div className="settings-empty">
                  {loading ? '读取配置中…' : '无法读取诊断信息'}
                </div>
              )
            ) : loading && !shared && !fileError ? (
              <div className="settings-empty">读取配置中…</div>
            ) : shared ? (
              <>
                {section === 'model' && <ModelSection {...shared} />}
                {section === 'context' && <ContextSection {...shared} />}
                {section === 'network' && <NetworkSection {...shared} />}
                {section === 'resource' && <ResourceSection {...shared} />}
                {section === 'advanced' && <AdvancedSection {...shared} />}
              </>
            ) : fileError ? (
              <div className="settings-empty">请先修复上方的配置文件错误</div>
            ) : scopeMissing ? (
              <div className="settings-empty">项目级配置不可用</div>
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
