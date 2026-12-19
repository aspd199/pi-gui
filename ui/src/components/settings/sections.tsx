import { useState } from 'react';
import type {
  ConfigResourceDir,
  ConfigResources,
  ConfigRevealTarget,
  ConfigSchemaField,
  ConfigScope,
  ConfigSource,
} from '../../lib/ipc.ts';
import { FieldRow, NumberInput, Section, Select, TextInput, Toggle, ToolTags } from './controls.tsx';
import {
  FIELDS,
  SECTION_FIELDS,
  isGlobalOnly,
  type FieldMeta,
  type FieldPath,
} from './fields.ts';

export interface SectionProps {
  scope: ConfigScope;
  values: Record<string, any>;
  effective: Record<string, any>;
  sources: Record<string, ConfigSource>;
  defaults: Record<string, any>;
  schema: Record<string, ConfigSchemaField>;
  fileExists: boolean;
  agentDir: string;
  resources: ConfigResources;
  providers: string[];
  models: Array<{ id: string; provider: string; name: string }>;
  saving: string | null;
  onSave: (patch: Record<string, unknown>, label: string) => void;
  onSaveDoc: (doc: Record<string, unknown>) => void;
  onReveal: (target: ConfigRevealTarget) => void;
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function valueAt(doc: Record<string, any>, path: string): any {
  let current: any = doc;
  for (const key of path.split('.')) {
    if (!isPlainObject(current)) return undefined;
    current = current[key];
  }
  return current;
}

function formatValue(value: unknown): string {
  if (value === undefined) return '未设置';
  if (typeof value === 'string') return value === '' ? '空字符串' : value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

function defaultText(defaults: Record<string, any>, path: string): string {
  const value = valueAt(defaults, path);
  return value === undefined ? '默认 未设置' : `默认 ${formatValue(value)}`;
}

function buildPatch(path: string, value: unknown): Record<string, unknown> {
  const keys = path.split('.');
  const patch: Record<string, unknown> = {};
  let cursor = patch;
  keys.forEach((key, index) => {
    if (index === keys.length - 1) {
      cursor[key] = value;
    } else {
      const next: Record<string, unknown> = {};
      cursor[key] = next;
      cursor = next;
    }
  });
  return patch;
}

function rowMeta(ctx: SectionProps, path: string) {
  const source = ctx.sources[path] ?? 'default';
  const configured = valueAt(ctx.values, path);
  const effectiveValue = valueAt(ctx.effective, path);
  const same = JSON.stringify(configured) === JSON.stringify(effectiveValue);
  return {
    source,
    effectiveText: same ? undefined : `生效值：${formatValue(effectiveValue)}`,
    overrideNote: ctx.scope === 'global' && source === 'project',
  };
}

function InvalidValue({ expected, value }: { expected: string; value: unknown }) {
  return (
    <span className="setting-error">
      值类型异常（期望 {expected}）：{JSON.stringify(value)}
    </span>
  );
}

function FieldControl({
  path,
  meta,
  ctx,
  configured,
  locked,
}: {
  path: FieldPath;
  meta: FieldMeta;
  ctx: SectionProps;
  configured: any;
  locked: boolean;
}) {
  const disabled = ctx.saving !== null || locked;
  const save = (value: unknown) => ctx.onSave(buildPatch(path, value), meta.label);

  switch (meta.control) {
    case 'provider': {
      if (configured !== undefined && typeof configured !== 'string') {
        return <InvalidValue expected="字符串" value={configured} />;
      }
      const options = [...ctx.providers];
      const effectiveProvider = valueAt(ctx.effective, 'defaultProvider');
      for (const candidate of [effectiveProvider, configured]) {
        if (typeof candidate === 'string' && !options.includes(candidate)) options.push(candidate);
      }
      const change = (next: string) => {
        const stillValid = ctx.models.some(
          (item) => item.provider === next && item.id === valueAt(ctx.values, 'defaultModel'),
        );
        ctx.onSave(
          stillValid ? { defaultProvider: next } : { defaultProvider: next, defaultModel: null },
          meta.label,
        );
      };
      return (
        <Select
          value={configured ?? null}
          disabled={disabled}
          options={options.map((item) => ({ value: item, label: item }))}
          onChange={change}
        />
      );
    }
    case 'model': {
      if (configured !== undefined && typeof configured !== 'string') {
        return <InvalidValue expected="字符串" value={configured} />;
      }
      const provider = valueAt(ctx.values, 'defaultProvider');
      const activeProvider = typeof provider === 'string' ? provider : null;
      const options = ctx.models
        .filter((item) => !activeProvider || item.provider === activeProvider)
        .map((item) => ({ value: item.id, label: item.id }));
      if (options.length) {
        return (
          <Select
            value={configured ?? null}
            disabled={disabled}
            options={options}
            onChange={(next) => save(next)}
          />
        );
      }
      return (
        <TextInput
          value={configured ?? null}
          placeholder={meta.placeholder}
          disabled={disabled}
          onChange={(next) => save(next)}
        />
      );
    }
    case 'select': {
      if (configured !== undefined && typeof configured !== 'string') {
        return <InvalidValue expected="字符串" value={configured} />;
      }
      const fieldSchema = ctx.schema[path];
      const candidates = fieldSchema?.enum ?? fieldSchema?.consts;
      if (!Array.isArray(candidates) || candidates.length === 0) {
        return <span className="setting-error">schema 未提供 {path} 的候选值</span>;
      }
      const options = candidates.map((item) => {
        const value = String(item);
        const meaning = meta.enumLabels?.[value];
        return { value, label: meaning ? `${value}（${meaning}）` : value };
      });
      return (
        <Select
          value={configured ?? null}
          disabled={disabled}
          options={options}
          onChange={(next) => save(next)}
        />
      );
    }
    case 'tools': {
      if (configured !== undefined && !Array.isArray(configured)) {
        return <InvalidValue expected="字符串数组" value={configured} />;
      }
      const tools: unknown[] = Array.isArray(configured) ? configured : [];
      const bad = tools.find((item) => typeof item !== 'string');
      if (bad !== undefined) return <InvalidValue expected="字符串数组" value={configured} />;
      return (
        <ToolTags
          value={tools as string[]}
          disabled={disabled}
          onChange={(next) => save(next.length ? next : null)}
        />
      );
    }
    case 'toggle': {
      if (configured !== undefined && typeof configured !== 'boolean') {
        return <InvalidValue expected="布尔值" value={configured} />;
      }
      const fallback = valueAt(ctx.defaults, path);
      if (typeof fallback !== 'boolean') {
        return <span className="setting-error">默认值缺失，无法确定未设置时的状态</span>;
      }
      return <Toggle value={configured ?? fallback} disabled={disabled} onChange={(next) => save(next)} />;
    }
    case 'number': {
      if (configured !== undefined && typeof configured !== 'number') {
        return <InvalidValue expected="数字" value={configured} />;
      }
      const fallback = valueAt(ctx.defaults, path);
      return (
        <NumberInput
          value={configured ?? null}
          placeholder={typeof fallback === 'number' ? String(fallback) : '默认'}
          disabled={disabled}
          onChange={(next) => save(next)}
        />
      );
    }
    case 'text': {
      if (configured !== undefined && typeof configured !== 'string') {
        return <InvalidValue expected="字符串" value={configured} />;
      }
      return (
        <TextInput
          value={configured ?? null}
          placeholder={meta.placeholder}
          disabled={disabled}
          onChange={(next) => save(next)}
        />
      );
    }
    case 'timeout': {
      if (
        configured !== undefined &&
        configured !== 'disabled' &&
        typeof configured !== 'number'
      ) {
        return <InvalidValue expected={'数字或 "disabled"'} value={configured} />;
      }
      const idleDisabled = configured === 'disabled';
      return (
        <div className="setting-inline">
          <Toggle
            value={idleDisabled}
            disabled={disabled}
            onChange={(next) => save(next ? 'disabled' : null)}
          />
          <NumberInput
            value={typeof configured === 'number' ? configured : null}
            placeholder="默认"
            disabled={disabled || idleDisabled}
            onChange={(next) => save(next)}
          />
        </div>
      );
    }
  }
  const exhaustive: never = meta.control;
  return exhaustive;
}

function FieldItem({ path, ctx }: { path: FieldPath; ctx: SectionProps }) {
  const meta = FIELDS[path];
  const locked = isGlobalOnly(path) && ctx.scope === 'project';
  const state = rowMeta(ctx, path);
  const hint = [meta.hint, defaultText(ctx.defaults, path)].filter(Boolean).join('；');
  return (
    <FieldRow
      label={meta.label}
      hint={hint}
      disabled={locked}
      marked={locked ? '项目级不支持' : undefined}
      source={state.source}
      effectiveText={state.effectiveText}
      overrideNote={state.overrideNote}
    >
      <FieldControl
        path={path}
        meta={meta}
        ctx={ctx}
        configured={valueAt(ctx.values, path)}
        locked={locked}
      />
    </FieldRow>
  );
}

export function ModelSection(props: SectionProps) {
  return (
    <Section title="模型与工具" note="默认值只影响新会话，已打开的会话需要重新选择模型。">
      {SECTION_FIELDS.model.map((path) => (
        <FieldItem key={path} path={path} ctx={props} />
      ))}
    </Section>
  );
}

export function ContextSection(props: SectionProps) {
  return (
    <Section
      title="上下文压缩"
      note="会话接近模型上限时，pi 把较早的内容摘要成一段，保留最近的原文继续对话。"
    >
      {SECTION_FIELDS.context.map((path) => (
        <FieldItem key={path} path={path} ctx={props} />
      ))}
    </Section>
  );
}

export function NetworkSection(props: SectionProps) {
  return (
    <Section
      title="连接与安全"
      note="标记“项目级不支持”的项 pi 只读取用户级，写进项目级文件也不会生效。"
    >
      {SECTION_FIELDS.network.map((path) => (
        <FieldItem key={path} path={path} ctx={props} />
      ))}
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
          <span className={`setting-res-kind is-${item.kind}`}>
            {item.kind === 'dir' ? '目录' : '文件'}
          </span>
          <span className="setting-res-name">{item.name}</span>
          <span className="setting-res-date">{formatDate(item.mtimeMs)}</span>
        </span>
      ))}
    </div>
  );
}

function PackageList({ value }: { value: unknown }) {
  if (value === undefined) return <span className="setting-empty">未配置</span>;
  if (!Array.isArray(value)) return <InvalidValue expected="数组" value={value} />;
  const invalid = value.find(
    (item) =>
      typeof item !== 'string' &&
      !(isPlainObject(item) && typeof item.source === 'string'),
  );
  if (invalid !== undefined) return <InvalidValue expected="字符串或含 source 的对象" value={invalid} />;
  if (value.length === 0) return <span className="setting-empty">未配置</span>;
  return (
    <div className="setting-packages">
      {value.map((item) => {
        const source = typeof item === 'string' ? item : (item as { source: string }).source;
        const name = source.split(/[\\/]/).filter(Boolean).pop();
        if (!name) {
          return (
            <span key={source} className="setting-error">
              包来源为空：{JSON.stringify(item)}
            </span>
          );
        }
        return (
          <span key={source} className="setting-package" title={source}>
            {name}
          </span>
        );
      })}
    </div>
  );
}

export function ResourceSection(props: SectionProps) {
  const { scope, effective, sources, agentDir, resources, onReveal } = props;
  const packages = valueAt(effective, 'packages');
  const packageSource = sources.packages ?? 'default';
  const projectItems = (kind: keyof ConfigResources) => resources[kind].project?.items ?? [];

  return (
    <>
      <Section title="已声明的包" note="合并用户级与项目级后实际加载的 packages，只读。">
        <FieldRow
          label="包列表"
          hint={Array.isArray(packages) ? `${packages.length} 个` : undefined}
          source={packageSource}
          overrideNote={scope === 'global' && packageSource === 'project'}
        >
          <PackageList value={packages} />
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

export function AdvancedSection({ values, fileExists, saving, onSaveDoc }: SectionProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const text = draft ?? JSON.stringify(values, null, 2);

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
      note={
        fileExists
          ? '这里显示当前作用域文件的全部键，包括界面还没做控件的项。保存会用文本内容整体替换该文件。'
          : '当前作用域的文件尚未创建，保存后会新建。'
      }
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
