export type FieldControl =
  | 'provider'
  | 'model'
  | 'select'
  | 'tools'
  | 'toggle'
  | 'number'
  | 'text'
  | 'timeout';

export interface FieldMeta {
  label: string;
  control: FieldControl;
  hint?: string;
  placeholder?: string;
  enumLabels?: Record<string, string>;
}

// pi docs/settings.md 标明只能写在用户级的键：cacheWarming(:24)、defaultProjectTrust(:39)、httpProxy(:128)、selfUpdateCommand(:148)
export const GLOBAL_ONLY = [
  'cacheWarming',
  'defaultProjectTrust',
  'httpProxy',
  'selfUpdateCommand',
] as const;

export function isGlobalOnly(path: string): boolean {
  const top = path.split('.')[0];
  return (GLOBAL_ONLY as readonly string[]).includes(top);
}

const FIELD_TABLE = {
  defaultProvider: { label: '默认提供商', control: 'provider' },
  defaultModel: { label: '默认模型', control: 'model', placeholder: 'provider/model' },
  defaultThinkingLevel: { label: '思考层级', control: 'select' },
  defaultTools: {
    label: '默认工具',
    control: 'tools',
    hint: '以 + 开头表示追加，以 - 开头表示排除；纯名字会替换整个默认集',
  },
  'compaction.enabled': { label: '自动压缩', control: 'toggle' },
  'compaction.reserveTokens': {
    label: '预留 token',
    control: 'number',
    hint: '剩余低于该值时开始压缩',
  },
  'compaction.keepRecentTokens': {
    label: '保留最近 token',
    control: 'number',
    hint: '压缩时原样保留的近期内容',
  },
  httpProxy: {
    label: 'HTTP 代理',
    control: 'text',
    placeholder: 'http://127.0.0.1:1088',
    hint: '留空表示不使用代理',
  },
  httpIdleTimeoutMs: {
    label: '空闲超时',
    control: 'timeout',
    hint: '毫秒；关闭后连接不会因为空闲被断开',
  },
  defaultProjectTrust: {
    label: '项目信任',
    control: 'select',
    hint: '决定新项目是否加载其 .pi 下的扩展与配置',
    enumLabels: { ask: '每次询问', always: '一律信任', never: '一律不信任' },
  },
} satisfies Record<string, FieldMeta>;

export type FieldPath = keyof typeof FIELD_TABLE;

export const FIELDS: Record<FieldPath, FieldMeta> = FIELD_TABLE;

export const SECTION_FIELDS = {
  model: ['defaultProvider', 'defaultModel', 'defaultThinkingLevel', 'defaultTools'],
  context: ['compaction.enabled', 'compaction.reserveTokens', 'compaction.keepRecentTokens'],
  network: ['httpProxy', 'httpIdleTimeoutMs', 'defaultProjectTrust'],
} as const satisfies Record<string, readonly FieldPath[]>;

export const NAV_SECTIONS = [
  { key: 'system', label: '系统' },
  { key: 'model', label: '模型与工具' },
  { key: 'context', label: '上下文' },
  { key: 'network', label: '连接与安全' },
  { key: 'resource', label: '扩展与技能' },
  { key: 'advanced', label: '其它设置' },
  { key: 'diagnostics', label: '诊断' },
] as const;

export type SectionKey = (typeof NAV_SECTIONS)[number]['key'];
