import { useState } from 'react';
import type { ConfigResourceDir, ConfigResources, ConfigScope } from '../../lib/ipc.ts';
import { FieldRow, NumberInput, Section, Select, TextInput, Toggle, ToolTags } from './controls.tsx';

const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

const TRUST_OPTIONS = [
  { value: 'ask', label: 'ask（每次询问）' },
  { value: 'always', label: 'always（一律信任）' },
  { value: 'never', label: 'never（一律不信任）' },
];

export interface SectionProps {
  scope: ConfigScope;
  values: Record<string, any>;
  defaults: Record<string, any>;
  fileDoc: Record<string, any> | null;
  agentDir: string;
  resources: ConfigResources;
  providers: string[];
  models: Array<{ id: string; provider: string; name: string }>;
  saving: string | null;
  onSave: (patch: Record<string, unknown>, label: string) => void;
  onSaveDoc: (doc: Record<string, unknown>) => void;
  onReveal: (target: 'agent' | 'project') => void;
}

function locked(scope: ConfigScope, globalOnly?: boolean): boolean {
  return Boolean(globalOnly) && scope === 'project';
}

export function ModelSection(props: SectionProps) {
  const { scope, values, defaults, providers, models, saving, onSave } = props;
  const level = values.defaultThinkingLevel ?? null;
  const provider = values.defaultProvider ?? null;
  const activeProvider = provider ?? providers[0] ?? null;
  const modelOptions = models
    .filter((item) => !activeProvider || item.provider === activeProvider)
    .map((item) => ({ value: item.id, label: item.id }));

  // 换提供商时，旧模型若不属于该提供商就一并清掉，避免写出不匹配的组合
  const changeProvider = (next: string) => {
    const stillValid = models.some(
      (item) => item.provider === next && item.id === values.defaultModel,
    );
    onSave(
      stillValid ? { defaultProvider: next } : { defaultProvider: next, defaultModel: null },
      '默认提供商',
    );
  };

  return (
    <Section title="模型与工具" note="默认值只影响新会话，已打开的会话需要重新选择模型。">
      <FieldRow label="默认提供商" hint={`默认值 ${defaults.defaultProvider ?? '未设置'}`}>
        <Select
          value={provider}
          disabled={saving !== null}
          options={providers.map((item) => ({ value: item, label: item }))}
          onChange={changeProvider}
        />
      </FieldRow>
      <FieldRow label="默认模型" hint={`默认值 ${defaults.defaultModel ?? '未设置'}`}>
        {modelOptions.length ? (
          <Select
            value={values.defaultModel ?? null}
            disabled={saving !== null}
            options={modelOptions}
            onChange={(next) => onSave({ defaultModel: next }, '默认模型')}
          />
        ) : (
          <TextInput
            value={values.defaultModel ?? null}
            placeholder="provider/model"
            disabled={saving !== null}
            onChange={(next) => onSave({ defaultModel: next }, '默认模型')}
          />
        )}
      </FieldRow>
      <FieldRow label="思考层级" hint={`默认值 ${defaults.defaultThinkingLevel ?? '未设置'}`}>
        <Select
          value={level}
          disabled={saving !== null}
          options={THINKING_LEVELS.map((item) => ({ value: item, label: item }))}
          onChange={(next) => onSave({ defaultThinkingLevel: next }, '思考层级')}
        />
      </FieldRow>
      <FieldRow label="默认工具" hint="以 + 开头表示追加，以 - 开头表示排除；纯名字会替换整个默认集">
        <ToolTags
          value={Array.isArray(values.defaultTools) ? values.defaultTools : []}
          disabled={saving !== null}
          onChange={(next) => onSave({ defaultTools: next }, '默认工具')}
        />
      </FieldRow>
      <div className="settings-scope-hint">
        当前写入：{scope === 'project' ? '项目 .pi/settings.json' : '用户级 agent/settings.json'}
      </div>
    </Section>
  );
}

export function ContextSection(props: SectionProps) {
  const { values, defaults, saving, onSave } = props;
  const compaction = values.compaction ?? {};
  const fallback = defaults.compaction ?? {};

  return (
    <Section
      title="上下文压缩"
      note="会话接近模型上限时，pi 把较早的内容摘要成一段，保留最近的原文继续对话。"
    >
      <FieldRow label="自动压缩" hint={`默认 ${fallback.enabled === false ? '关闭' : '开启'}`}>
        <Toggle
          value={compaction.enabled !== false}
          disabled={saving !== null}
          onChange={(next) => onSave({ compaction: { enabled: next } }, '自动压缩')}
        />
      </FieldRow>
      <FieldRow
        label="预留 token"
        hint={`剩余低于该值时开始压缩，默认 ${fallback.reserveTokens ?? 16384}`}
      >
        <NumberInput
          value={typeof compaction.reserveTokens === 'number' ? compaction.reserveTokens : null}
          placeholder={String(fallback.reserveTokens ?? 16384)}
          disabled={saving !== null}
          onChange={(next) => onSave({ compaction: { reserveTokens: next } }, '预留 token')}
        />
      </FieldRow>
      <FieldRow
        label="保留最近 token"
        hint={`压缩时原样保留的近期内容，默认 ${fallback.keepRecentTokens ?? 20000}`}
      >
        <NumberInput
          value={
            typeof compaction.keepRecentTokens === 'number' ? compaction.keepRecentTokens : null
          }
          placeholder={String(fallback.keepRecentTokens ?? 20000)}
          disabled={saving !== null}
          onChange={(next) => onSave({ compaction: { keepRecentTokens: next } }, '保留最近 token')}
        />
      </FieldRow>
    </Section>
  );
}

export function NetworkSection(props: SectionProps) {
  const { scope, values, defaults, saving, onSave } = props;
  const idleDisabled = values.httpIdleTimeoutMs === 'disabled';
  const idleValue =
    typeof values.httpIdleTimeoutMs === 'number' ? values.httpIdleTimeoutMs : null;

  return (
    <Section title="连接与安全" note="代理与信任策略只能写在用户级，项目级里的值 pi 不会读取。">
      <FieldRow
        label="HTTP 代理"
        hint={defaults.httpProxy ? `默认 ${defaults.httpProxy}` : '留空表示不使用代理'}
        disabled={locked(scope, true)}
        marked={locked(scope, true) ? '项目级不支持' : undefined}
      >
        <TextInput
          value={values.httpProxy ?? null}
          placeholder="http://127.0.0.1:1088"
          disabled={saving !== null || locked(scope, true)}
          onChange={(next) => onSave({ httpProxy: next }, 'HTTP 代理')}
        />
      </FieldRow>
      <FieldRow
        label="空闲超时"
        hint="毫秒；关闭后连接不会因为空闲被断开"
        disabled={locked(scope, true)}
        marked={locked(scope, true) ? '项目级不支持' : undefined}
      >
        <div className="setting-inline">
          <Toggle
            value={idleDisabled}
            disabled={saving !== null || locked(scope, true)}
            onChange={(next) =>
              onSave({ httpIdleTimeoutMs: next ? 'disabled' : null }, '空闲超时')
            }
          />
          <NumberInput
            value={idleValue}
            placeholder="默认"
            disabled={saving !== null || idleDisabled || locked(scope, true)}
            onChange={(next) => onSave({ httpIdleTimeoutMs: next }, '空闲超时')}
          />
        </div>
      </FieldRow>
      <FieldRow
        label="项目信任"
        hint="决定新项目是否加载其 .pi 下的扩展与配置"
        disabled={locked(scope, true)}
        marked={locked(scope, true) ? '项目级不支持' : undefined}
      >
        <Select
          value={values.defaultProjectTrust ?? null}
          options={TRUST_OPTIONS}
          disabled={saving !== null || locked(scope, true)}
          onChange={(next) => onSave({ defaultProjectTrust: next }, '项目信任')}
        />
      </FieldRow>
    </Section>
  );
}

function formatDate(ms: number): string {
  if (!ms) return '';
  const date = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function ResourceList({ dir }: { dir: ConfigResourceDir | null }) {
  if (!dir || !dir.exists) {
    return <span className="setting-empty">{dir?.error ? dir.error : '目录不存在'}</span>;
  }
  if (dir.items.length === 0) return <span className="setting-empty">空目录</span>;
  return (
    <div className="setting-res-list">
      {dir.items.map((item) => (
        <span key={item.path} className="setting-res-item" title={item.path}>
          <span className={`setting-res-kind is-${item.kind}`}>{item.kind === 'dir' ? '目录' : '文件'}</span>
          <span className="setting-res-name">{item.name}</span>
          <span className="setting-res-date">{formatDate(item.mtimeMs)}</span>
        </span>
      ))}
    </div>
  );
}

export function ResourceSection(props: SectionProps) {
  const { values, agentDir, resources, onReveal } = props;
  const packages = Array.isArray(values.packages) ? values.packages : [];
  const projectItems = (kind: keyof ConfigResources) => resources[kind].project?.items ?? [];

  return (
    <>
      <Section title="已声明的包" note="来自 settings.json 的 packages，由 pi 自己加载与更新。">
        <FieldRow label="包列表" hint={`${packages.length} 个`}>
          <div className="setting-packages">
            {packages.length === 0 && <span className="setting-empty">未配置</span>}
            {packages.map((item: unknown) => {
              const source = typeof item === 'string' ? item : String((item as any)?.source ?? '');
              const name = source.split(/[\\/]/).filter(Boolean).pop() ?? source;
              return (
                <span key={source} className="setting-package" title={source}>
                  {name}
                </span>
              );
            })}
          </div>
        </FieldRow>
        <FieldRow label="目录" hint={agentDir}>
          <button type="button" className="btn" onClick={() => onReveal('agent')}>
            打开目录
          </button>
        </FieldRow>
      </Section>

      <Section
        title="目录中的扩展"
        note="直接放在扩展目录里的文件与文件夹，不写进 settings.json。新增或删除需要重开会话才生效。"
      >
        <FieldRow label="扩展" hint={resources.extensions.global.path}>
          <ResourceList dir={resources.extensions.global} />
        </FieldRow>
        {projectItems('extensions').length > 0 && (
          <FieldRow label="项目扩展" hint={resources.extensions.project?.path}>
            <ResourceList dir={resources.extensions.project} />
          </FieldRow>
        )}
      </Section>

      <Section title="技能与提示词" note="技能目录通常是链接，指向集中的技能仓库。">
        <FieldRow label="技能" hint={resources.skills.global.path}>
          <ResourceList dir={resources.skills.global} />
        </FieldRow>
        {(resources.prompts.global.items.length > 0 || projectItems('prompts').length > 0) && (
          <FieldRow label="提示词" hint={resources.prompts.global.path}>
            <ResourceList dir={resources.prompts.global} />
          </FieldRow>
        )}
      </Section>
    </>
  );
}

export function AdvancedSection({ fileDoc, saving, onSaveDoc }: SectionProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const text = draft ?? JSON.stringify(fileDoc ?? {}, null, 2);

  const submit = () => {
    try {
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setError('顶层必须是 JSON 对象');
        return;
      }
      setError(null);
      onSaveDoc(parsed as Record<string, unknown>);
      setDraft(null);
    } catch (err) {
      setError(`JSON 解析失败：${(err as Error).message}`);
    }
  };

  return (
    <Section
      title="其它设置"
      note="这里显示当前作用域文件的全部键，包括界面还没做控件的项。保存会用文本内容整体替换该文件。"
    >
      <textarea
        className="setting-json"
        value={text}
        spellCheck={false}
        rows={16}
        disabled={saving !== null}
        onChange={(event) => {
          setDraft(event.target.value);
          setError(null);
        }}
      />
      <div className="settings-scope-hint">
        {error ? <span className="setting-error">{error}</span> : '保存前会校验 JSON 与文件冲突'}
        <button type="button" className="btn" disabled={saving !== null || draft === null} onClick={submit}>
          保存文本
        </button>
        <button
          type="button"
          className="btn"
          disabled={draft === null}
          onClick={() => {
            setDraft(null);
            setError(null);
          }}
        >
          撤销
        </button>
      </div>
    </Section>
  );
}
