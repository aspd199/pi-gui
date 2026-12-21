import { useCallback, useEffect, useState } from 'react';
import { Method, isOutcomeUnknown } from '../../lib/ipc.ts';
import type {
  BridgeClient,
  ConfigWriteResult,
  SystemAgentsScope,
  SystemFileInfo,
  SystemFilesSnapshot,
} from '../../lib/ipc.ts';
import { Section } from './controls.tsx';

function describeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function baseName(filePath: string): string {
  return filePath.split(/[\\/]/).pop() ?? filePath;
}

const SCOPE_LABEL: Record<SystemAgentsScope, string> = {
  global: '用户级',
  project: '项目级',
  ancestor: '上级目录',
};

const AGENTS_NOTE: Record<SystemAgentsScope, string> = {
  global: '对所有工作目录生效，保存后新开会话生效。',
  project: '当前工作目录的指令，仅对该目录下的会话生效，保存后新开会话生效。',
  ancestor: '该目录下的项目都会加载它，保存后新开会话生效。',
};

type EditorTarget =
  | { key: 'preamble'; file: 'preamble'; title: string; note: string }
  | {
      key: string;
      file: 'agents';
      scope: SystemAgentsScope;
      dir: string;
      title: string;
      note: string;
    };

function editorTargets(snapshot: SystemFilesSnapshot): EditorTarget[] {
  const targets: EditorTarget[] = [
    {
      key: 'preamble',
      file: 'preamble',
      title: '前导提示词 · PREAMBLE.md',
      note: '新会话首次对话时，用该文件内容替换系统提示的 preamble 段，其余段落保持原样；仅对之后新建的会话生效。文件存在时按内容替换（保存为空即清空 preamble），文件不存在则沿用 pi 默认。',
    },
  ];
  for (const entry of snapshot.agents) {
    targets.push({
      key: `agents:${entry.scope}:${entry.dir}`,
      file: 'agents',
      scope: entry.scope,
      dir: entry.dir,
      title: `${SCOPE_LABEL[entry.scope]} · ${baseName(entry.file.path)}`,
      note: `${AGENTS_NOTE[entry.scope]}pi 在同一目录按 AGENTS.override.md、AGENTS.md、CLAUDE.md 的优先级取首个存在的文件。`,
    });
  }
  return targets;
}

function infoOf(snapshot: SystemFilesSnapshot, spec: EditorTarget): SystemFileInfo | null {
  if (spec.file === 'preamble') return snapshot.preamble;
  return snapshot.agents.find((entry) => entry.scope === spec.scope && entry.dir === spec.dir)?.file ?? null;
}

export function SystemSection({
  client,
  cwd,
  onSaved,
}: {
  client: BridgeClient;
  cwd: string | null;
  onSaved: (label: string) => void;
}) {
  const [files, setFiles] = useState<SystemFilesSnapshot | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const next = await client.request<SystemFilesSnapshot>(Method.SYSTEM_READ, { cwd });
      setFiles(next);
      setError(null);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setLoading(false);
    }
  }, [client, cwd]);

  useEffect(() => {
    setFiles(null);
    setDrafts({});
    setErrors({});
    void load();
  }, [load]);

  const reload = useCallback(async (): Promise<SystemFilesSnapshot | null> => {
    try {
      const next = await client.request<SystemFilesSnapshot>(Method.SYSTEM_READ, { cwd });
      setFiles(next);
      return next;
    } catch {
      return null;
    }
  }, [client, cwd]);

  const clearDraft = (key: string) => {
    setDrafts((current) => {
      if (!(key in current)) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
  };

  const setNote = (key: string, message: string | undefined) => {
    setErrors((current) => ({ ...current, [key]: message as string }));
  };

  const save = useCallback(
    async (spec: EditorTarget, info: SystemFileInfo) => {
      const draft = drafts[spec.key];
      if (draft === undefined) return;
      setSaving(spec.key);
      setErrors((current) => ({ ...current, [spec.key]: '' }));
      const payload =
        spec.file === 'preamble'
          ? { file: 'preamble', text: draft, base: info.sha256 }
          : { file: 'agents', scope: spec.scope, dir: spec.dir, text: draft, base: info.sha256, cwd };
      try {
        await client.request<ConfigWriteResult>(Method.SYSTEM_WRITE, payload);
        const next = await reload();
        clearDraft(spec.key);
        onSaved(spec.title);
        if (!next) setNote(spec.key, '已写入，但重新读取失败');
      } catch (err) {
        if (isOutcomeUnknown(err)) {
          const next = await reload();
          if (next && infoOf(next, spec)?.text === draft) {
            clearDraft(spec.key);
            onSaved(spec.title);
          } else {
            setNote(spec.key, '写入结果未知，已重新读取文件：内容与草稿不一致，请核对后再保存');
          }
        } else {
          await reload();
          setNote(spec.key, describeError(err));
        }
      } finally {
        setSaving(null);
      }
    },
    [client, cwd, drafts, onSaved, reload],
  );

  if (!files) {
    return (
      <>
        {error && (
          <div className="settings-banner is-error">
            <span>{error}</span>
            <button type="button" className="btn" onClick={() => void load()}>
              重新加载
            </button>
          </div>
        )}
        <div className="settings-empty">{loading ? '读取系统文件…' : '无法读取系统文件'}</div>
      </>
    );
  }

  return (
    <>
      {editorTargets(files).map((spec) => {
        const info = infoOf(files, spec);
        if (!info) return null;
        const original = info.text ?? '';
        const draft = drafts[spec.key];
        const text = draft ?? original;
        const dirty = draft !== undefined && draft !== original;
        const localError = errors[spec.key] || undefined;
        const busy = saving !== null;
        return (
          <Section key={spec.key} title={spec.title} note={spec.note}>
            <div className="system-file-meta">
              <code className="system-path" title={info.path}>
                {info.path}
              </code>
              <span className={`system-state${info.exists ? '' : ' is-missing'}`}>
                {info.exists ? `存在 · ${info.size} 字节` : '尚未创建，保存后生成'}
              </span>
            </div>
            {info.error && <span className="setting-error system-error">读取失败：{info.error}</span>}
            <textarea
              className="setting-json system-editor"
              value={text}
              rows={12}
              spellCheck={false}
              disabled={busy}
              onChange={(event) => {
                const value = event.target.value;
                setDrafts((current) => ({ ...current, [spec.key]: value }));
                if (localError) setNote(spec.key, '');
              }}
            />
            <div className="settings-scope-hint">
              {localError ? (
                <span className="setting-error">{localError}</span>
              ) : (
                <span>保存前会检查文件是否被其他程序改动</span>
              )}
              <button type="button" className="btn" disabled={!dirty || busy} onClick={() => void save(spec, info)}>
                {saving === spec.key ? '保存中…' : '保存'}
              </button>
              <button
                type="button"
                className="btn"
                disabled={!dirty || busy}
                onClick={() => {
                  clearDraft(spec.key);
                  setNote(spec.key, '');
                }}
              >
                撤销
              </button>
            </div>
          </Section>
        );
      })}
      {!cwd && (
        <p className="system-hint">尚未打开会话：只显示用户级文件，打开会话后可编辑项目级与上级目录的 AGENTS。</p>
      )}
    </>
  );
}

