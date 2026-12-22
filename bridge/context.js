import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';

const TEXT = 'text';

function blocksOf(content) {
  if (typeof content === 'string') return [{ type: TEXT, text: content }];
  return Array.isArray(content) ? content : [];
}

function textOf(content) {
  if (typeof content === 'string') return content;
  return blocksOf(content)
    .filter((block) => block?.type === TEXT)
    .map((block) => String(block.text ?? ''))
    .join('');
}

function toolNamesOf(message) {
  const names = new Set();
  if (message?.role === 'toolResult' && typeof message.toolName === 'string' && message.toolName) {
    names.add(message.toolName);
  }
  for (const block of blocksOf(message?.content)) {
    if (block?.type !== 'toolCall' && block?.type !== 'tool_call') continue;
    const name = typeof block.name === 'string' ? block.name : '';
    if (!name) continue;
    names.add(typeof block.namespace === 'string' && block.namespace ? `${block.namespace}.${name}` : name);
  }
  return [...names];
}

function messageRoleReason(role) {
  if (role === 'system') return '系统提示';
  if (role === 'toolResult') return '工具结果';
  if (role === 'bashExecution') return 'bash 命令记录';
  if (role !== 'user' && role !== 'assistant') return '不支持的消息类型';
  return null;
}

function bashTextOf(message) {
  const prefix = message?.excludeFromContext ? '!!' : '!';
  let text = `${prefix} ${String(message?.command ?? '')}`;
  if (message?.output) text += `\n${String(message.output)}`;
  if (message?.cancelled) text += '\n（已取消）';
  else if (typeof message?.exitCode === 'number' && message.exitCode !== 0) {
    text += `\n（退出码 ${message.exitCode}）`;
  }
  if (message?.truncated) {
    text += '\n（输出已截断';
    if (message.fullOutputPath) text += `，完整输出：${message.fullOutputPath}`;
    else if (message.fullOutputError) text += `：${message.fullOutputError}`;
    text += '）';
  }
  return text;
}

function blockText(block) {
  if (block?.type === TEXT) return String(block.text ?? '');
  if (block?.type === 'thinking') return String(block.thinking ?? '');
  if (block?.type === 'toolCall' || block?.type === 'tool_call') {
    const args = block.arguments === undefined ? '' : `(${JSON.stringify(block.arguments)})`;
    return `${String(block.name ?? '')}${args}`;
  }
  return '';
}

function blockReason(type) {
  if (type === 'thinking') return '思考块';
  if (type === 'image') return '图片';
  if (type === 'toolCall' || type === 'tool_call') return '工具调用';
  return '非文本块';
}

// 消息内每个 content block 的可编辑性：只有 user / assistant 的 text 块可单独编辑，
// thinking、toolCall、image 及其它块只读并原样保留
function blockList(message) {
  const isMessage = Boolean(message) && typeof message === 'object';
  const roleReason = isMessage ? messageRoleReason(message.role) : '非消息条目';
  return blocksOf(message?.content).map((block, index) => {
    const type = typeof block?.type === 'string' ? block.type : 'unknown';
    if (roleReason) return { index, type, text: blockText(block), editable: false, reason: roleReason };
    if (type === TEXT) return { index, type, text: String(block.text ?? ''), editable: true, reason: null };
    return { index, type, text: blockText(block), editable: false, reason: blockReason(type) };
  });
}

function classify(message, blocks) {
  if (!message || typeof message !== 'object') return { editable: false, reason: '非消息条目', tools: [] };
  const tools = toolNamesOf(message);
  const list = blocks ?? blockList(message);
  if (list.some((block) => block.editable)) return { editable: true, reason: null, tools };
  const roleReason = messageRoleReason(message.role);
  if (roleReason) return { editable: false, reason: roleReason, tools };
  return { editable: false, reason: '无文本', tools };
}

function parseLines(raw) {
  return raw
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line, index) => {
      try {
        return JSON.parse(line);
      } catch {
        throw new Error(`第 ${index + 1} 行不是合法 JSON`);
      }
    });
}

function loadSession(sessionFile, leafId) {
  const records = parseLines(readFileSync(sessionFile, 'utf8'));
  if (records.length === 0) throw new Error('会话文件为空');
  const [header, ...entries] = records;
  if (header?.type !== 'session') throw new Error('会话文件缺少 session header');

  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const branch = [];
  const seen = new Set();
  let cursor = leafId ?? entries[entries.length - 1]?.id ?? null;
  while (cursor && byId.has(cursor) && !seen.has(cursor)) {
    seen.add(cursor);
    const entry = byId.get(cursor);
    branch.push(entry);
    cursor = entry.parentId ?? null;
  }
  branch.reverse();
  return { header, branch };
}

// 与 pi 的 buildContextEntries 一致：最新 compaction 之前的条目只保留 firstKeptEntryId（含）之后的部分，
// 更早的条目被摘要替代，不再进入模型上下文
function compactionState(branch) {
  let index = -1;
  for (let i = 0; i < branch.length; i += 1) {
    if (branch[i].type === 'compaction') index = i;
  }
  if (index < 0) return null;
  const entry = branch[index];
  let keptIndex = -1;
  for (let i = 0; i < index; i += 1) {
    if (branch[i].id === entry.firstKeptEntryId) {
      keptIndex = i;
      break;
    }
  }
  const cutoff = keptIndex >= 0 ? keptIndex : index;
  const skipped = new Set();
  for (let i = 0; i < cutoff; i += 1) skipped.add(branch[i].id);
  return { entry, index, skipped };
}

// 工具调用与对应 toolResult 必须成对移除，删除任意一方时要能找到整组消息
function toolGroups(branch) {
  const parent = new Map();
  const ensure = (id) => {
    if (!parent.has(id)) parent.set(id, id);
  };
  const find = (id) => {
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root);
    return root;
  };
  const union = (a, b) => {
    ensure(a);
    ensure(b);
    const left = find(a);
    const right = find(b);
    if (left !== right) parent.set(left, right);
  };
  const callOwner = new Map();
  for (const entry of branch) {
    if (entry.type !== 'message') continue;
    const message = entry.message;
    for (const block of blocksOf(message?.content)) {
      if (block?.type !== 'toolCall' && block?.type !== 'tool_call') continue;
      if (typeof block.id === 'string' && block.id) callOwner.set(block.id, entry.id);
    }
    if (message?.role === 'toolResult' && typeof message.toolCallId === 'string') {
      const owner = callOwner.get(message.toolCallId);
      if (owner) union(owner, entry.id);
    }
  }
  const components = new Map();
  for (const entry of branch) {
    if (entry.type !== 'message') continue;
    ensure(entry.id);
    const root = find(entry.id);
    const list = components.get(root) ?? [];
    list.push(entry.id);
    components.set(root, list);
  }
  return (entryId) => {
    ensure(entryId);
    return components.get(find(entryId)) ?? [entryId];
  };
}

// context_edit 按 targetId 取最新一条，语义与 pi 的 buildSessionProjection 一致
export function contextEditsOf(branch) {
  const edits = new Map();
  for (const entry of branch) {
    if (entry?.type === 'context_edit' && typeof entry.targetId === 'string') {
      edits.set(entry.targetId, entry);
    }
  }
  return edits;
}

// replacement 为 null 表示从模型上下文移除该条；非空则按 pi 规则替换 content
export function projectEditedMessage(message, edit) {
  if (!edit) return message;
  if (edit.replacement === null) return null;
  const replacement = edit.replacement;
  if (!replacement || typeof replacement !== 'object' || replacement.content === undefined) return message;
  const content =
    (message.role === 'assistant' || message.role === 'toolResult') && typeof replacement.content === 'string'
      ? [{ type: 'text', text: replacement.content }]
      : replacement.content;
  return { ...message, content };
}

export function readContext(sessionFile, leafId) {
  const { header, branch } = loadSession(sessionFile, leafId);
  const compaction = compactionState(branch);
  const groupOf = toolGroups(branch);
  const edits = contextEditsOf(branch);

  const sections = new Map();
  const contentParts = [];
  for (const entry of branch) {
    const message = entry.type === 'message' ? entry.message : null;
    if (message?.role !== 'system') continue;
    const text = textOf(message.content);
    if (text) contentParts.push(text);
    for (const [name, value] of Object.entries(message.sections ?? {})) {
      if (value === null) sections.delete(name);
      else sections.set(name, String(value));
    }
  }

  const messages = [];
  let index = 0;
  for (const entry of branch) {
    if (entry.type !== 'message') continue;
    const message = projectEditedMessage(entry.message, edits.get(entry.id));
    if (!message) continue;
    index += 1;
    const compacted = Boolean(compaction && compaction.skipped.has(entry.id));
    const bash = message?.role === 'bashExecution';
    const excluded = bash && Boolean(message.excludeFromContext);
    let blocks = bash
      ? [
          {
            index: 0,
            type: 'bash',
            text: bashTextOf(message),
            editable: false,
            reason: excluded ? '不进入模型上下文（!!）' : 'bash 命令记录（只读）',
          },
        ]
      : blockList(message);
    if (compacted) {
      blocks = blocks.map((block) => ({ ...block, editable: false, reason: '已被压缩摘要替代' }));
    }
    const classified = classify(message, blocks);
    const editable = compacted ? false : classified.editable;
    const reason = compacted
      ? '已被压缩摘要替代'
      : excluded
        ? '不进入模型上下文（!!）'
        : classified.reason;
    messages.push({
      entryId: entry.id,
      index,
      role: message?.role ?? 'unknown',
      timestamp: entry.timestamp ?? message?.timestamp ?? null,
      text: bash ? bashTextOf(message) : textOf(message?.content),
      editable,
      reason,
      tools: classified.tools,
      compacted,
      blocks,
      groupEntryIds: groupOf(entry.id),
    });
  }

  return {
    sessionFile,
    sessionId: header.id,
    cwd: header.cwd ?? null,
    leafId: branch[branch.length - 1]?.id ?? null,
    header,
    branch,
    compaction: compaction
      ? {
          entryId: compaction.entry.id,
          timestamp: compaction.entry.timestamp ?? null,
          tokensBefore: typeof compaction.entry.tokensBefore === 'number' ? compaction.entry.tokensBefore : null,
          firstKeptEntryId: typeof compaction.entry.firstKeptEntryId === 'string' ? compaction.entry.firstKeptEntryId : null,
          summary: String(compaction.entry.summary ?? ''),
        }
      : null,
    system: {
      sections: [...sections].map(([name, text]) => ({ name, text, length: text.length })),
      forcedContent: contentParts.length > 0 ? contentParts.join('\n') : null,
    },
    messages,
  };
}

const MCP_TOOL_NAME = /^mcp__(.+?)__(.+)$/;
// pi 的 MCP 扩展写的 mcp_servers 段：每行 `- mcp__<server> (<reach>)` 或带 `: <summary>`
const MCP_SERVER_LINE = /^- (mcp__\S+) \((codemode|tool_search)\)(?:: (.*))?$/;
const MCP_OMITTED_LINE = /^- … (\d+) more server/;
// codemode 段末尾的命名空间列表：`Namespaces of tools scripts can call...` 之后的 `- mcp__<server>: <摘要>`
const CODEMODE_NAMESPACES_HEAD = /^Namespaces of tools scripts can call/;
const CODEMODE_NAMESPACE_LINE = /^- (mcp__\S+?)(?:: (.*))?$/;
// pi 1.9.0 核心内置工具（dist/core/tools/index.js createAllToolDefinitions）
const BUILTIN_TOOL_NAMES = new Set(['read', 'bash', 'powershell', 'edit', 'write', 'grep', 'find', 'ls']);
// pi 1.9.0 内置扩展注册的工具：工具名 → 扩展名（dist/extensions/<name>/tool.js）
const BUILTIN_EXTENSION_TOOLS = new Map([
  ['codemode', 'codemode'],
  ['tool_search', 'tool-search'],
]);

// tool 声明没有提供者字段（pi-ai toToolDeclaration 只留 name / description / parameters），只能按内置名单归类
function toolProvider(name) {
  if (BUILTIN_TOOL_NAMES.has(name)) return 'builtin';
  return BUILTIN_EXTENSION_TOOLS.get(name) ?? 'extension';
}

/**
 * 从活跃分支的系统消息还原本会话已加载的运行时资源，合并规则与 pi-ai 的 getCurrentSystemMessage 一致：
 * sections 同名覆盖、null 删除；工具声明按 toolsRemoved / toolsAdded 增删。
 * RPC 没有工具与 MCP 接口，这两项只能从会话记录里取：
 * - tools：模型实际拿到的工具声明（不含 mcp__ 工具，它们归到 MCP 服务器下）
 * - mcpServers：direct 暴露的从已声明工具名 mcp__<server>__<tool> 归组；codemode / deferred 暴露的
 *   在 codemode 工具未激活时由 MCP 扩展写进 mcp_servers 提示段，激活后已连接的服务器改出现在
 *   codemode 段的命名空间列表（`- mcp__<server>: 摘要`）；hidden 暴露不会出现
 * @param {string} sessionFile
 * @param {string | null} [leafId]
 * @returns {{ tools: { name: string, description: string, provider: 'builtin' | 'codemode' | 'tool-search' | 'extension' }[], mcpServers: { name: string, reach: 'direct' | 'codemode' | 'tool_search', description: string | null, tools: string[] }[], mcpOmitted: number }}
 */
export function readRuntime(sessionFile, leafId = null) {
  const { branch } = loadSession(sessionFile, leafId);
  const sections = new Map();
  const declared = new Map();
  for (const entry of branch) {
    const message = entry.type === 'message' ? entry.message : null;
    if (message?.role !== 'system') continue;
    for (const [name, value] of Object.entries(message.sections ?? {})) {
      if (value === null) sections.delete(name);
      else sections.set(name, String(value));
    }
    for (const removed of message.toolsRemoved ?? []) declared.delete(removed.name);
    for (const added of message.toolsAdded ?? []) declared.set(added.name, added);
  }

  /** @type {Map<string, { name: string, reach: 'direct' | 'codemode' | 'tool_search', description: string | null, tools: string[] }>} */
  const servers = new Map();
  const tools = [];
  for (const tool of declared.values()) {
    const name = String(tool.name ?? '');
    const match = MCP_TOOL_NAME.exec(name);
    if (!match) {
      tools.push({ name, description: String(tool.description ?? ''), provider: toolProvider(name) });
      continue;
    }
    const serverName = `mcp__${match[1]}`;
    const server = servers.get(serverName) ?? { name: serverName, reach: 'direct', description: null, tools: [] };
    server.tools.push(match[2]);
    servers.set(serverName, server);
  }

  let mcpOmitted = 0;
  for (const line of (sections.get('mcp_servers') ?? '').split('\n')) {
    const omitted = MCP_OMITTED_LINE.exec(line);
    if (omitted) {
      mcpOmitted = Number(omitted[1]);
      continue;
    }
    const match = MCP_SERVER_LINE.exec(line);
    if (!match) continue;
    const existing = servers.get(match[1]);
    servers.set(match[1], {
      name: match[1],
      reach: /** @type {'codemode' | 'tool_search'} */ (match[2]),
      description: match[3] ?? null,
      tools: existing?.tools ?? [],
    });
  }

  // codemode 激活后，已连接的 codemode / deferred 服务器命名空间从 mcp_servers 段移到 codemode 段
  let inCodemodeNamespaces = false;
  for (const line of (sections.get('codemode') ?? '').split('\n')) {
    if (!inCodemodeNamespaces) {
      if (CODEMODE_NAMESPACES_HEAD.test(line)) inCodemodeNamespaces = true;
      continue;
    }
    if (!line.startsWith('- ')) break;
    const match = CODEMODE_NAMESPACE_LINE.exec(line);
    if (!match) continue;
    const existing = servers.get(match[1]);
    servers.set(match[1], {
      name: match[1],
      reach: existing?.reach ?? 'codemode',
      description: existing?.description ?? (match[2] || null),
      tools: existing?.tools ?? [],
    });
  }

  return { tools, mcpServers: [...servers.values()], mcpOmitted };
}

function makeIdFactory(used) {
  return () => {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const id = randomUUID().slice(0, 8);
      if (!used.has(id)) {
        used.add(id);
        return id;
      }
    }
    throw new Error('无法生成唯一的 entry id');
  };
}

// 按块替换 text block，其它块原样保留；结构非法直接抛错，不静默修正
function replacementContent(originalContent, edit) {
  const isString = typeof originalContent === 'string';
  const blocks = blocksOf(originalContent).map((block) => (block && typeof block === 'object' ? { ...block } : block));
  if (edit.blocks !== undefined) {
    for (const [key, value] of Object.entries(edit.blocks)) {
      const index = Number(key);
      if (!Number.isInteger(index) || index < 0 || index >= blocks.length) throw new Error(`块下标越界: ${key}`);
      if (blocks[index]?.type !== TEXT) throw new Error(`第 ${index} 个块不是文本块`);
      blocks[index] = { ...blocks[index], text: String(value) };
    }
    return isString ? String(blocks[0].text) : blocks;
  }
  const textIndexes = blocks.map((block, index) => (block?.type === TEXT ? index : -1)).filter((index) => index >= 0);
  if (textIndexes.length !== 1) throw new Error('消息必须恰有一个文本块才能整条替换');
  blocks[textIndexes[0]] = { ...blocks[textIndexes[0]], text: edit.text };
  return isString ? String(blocks[0].text) : blocks;
}

// 载荷结构错误直接抛错；语义不允许（system / toolResult / 无文本 / 多文本块整条替换）返回跳过原因
function editVerdict(message, edit) {
  if (!edit || typeof edit !== 'object' || Array.isArray(edit)) throw new Error('消息编辑载荷必须是对象');
  if (edit.remove) return null;
  if (edit.blocks !== undefined) {
    if (edit.blocks === null || typeof edit.blocks !== 'object' || Array.isArray(edit.blocks)) {
      throw new Error('blocks 必须是 块下标 → 文本 的对象');
    }
    if (edit.text !== undefined) throw new Error('不能同时指定 text 与 blocks');
    if (Object.keys(edit.blocks).length === 0) throw new Error('blocks 编辑为空');
    return messageRoleReason(message.role);
  }
  if (typeof edit.text !== 'string') throw new Error('消息编辑需要 text 字符串或 blocks 对象');
  const roleReason = messageRoleReason(message.role);
  if (roleReason) return roleReason;
  const texts = blocksOf(message.content).filter((block) => block?.type === TEXT);
  return texts.length === 1 ? null : '该消息不可编辑';
}

function verifyCopy(filePath, sessionId) {
  const records = parseLines(readFileSync(filePath, 'utf8'));
  const header = records[0];
  if (header?.type !== 'session' || header.id !== sessionId) throw new Error('副本 header 校验失败');
  const ids = new Set();
  for (const entry of records.slice(1)) {
    if (!entry?.id || ids.has(entry.id)) throw new Error(`副本 entry id 重复或缺失: ${entry?.id}`);
    if (entry.parentId && !ids.has(entry.parentId)) {
      throw new Error(`副本 parentId 链断裂: ${entry.id} → ${entry.parentId}`);
    }
    ids.add(entry.id);
  }
  return ids.size;
}

/**
 * 从原会话复制活跃分支生成新会话文件，并把编辑追加在分支末端。
 * prune 为 true 时同时剔除被 compaction 略过的条目，并重链接剩余条目。
 * 任何一步失败都删除副本，原文件始终只读。
 * @param {{ sourcePath: string, header: any, branch: any[], edits: { sections?: Record<string, string|null>, messages?: Record<string, { text?: string, remove?: boolean, blocks?: Record<string, string> }>, prune?: boolean } }} input
 */
export function writeEditedCopy({ sourcePath, header, branch, edits }) {
  if (branch.length === 0) throw new Error('当前分支为空，没有可复制的上下文');

  const compaction = compactionState(branch);
  const removable = new Set();
  if (edits?.prune && compaction) {
    for (const entry of branch) {
      if (!compaction.skipped.has(entry.id)) continue;
      // 压缩前的 system 消息保留在链头：readContext 靠它们聚合系统提示分段，且 pi 本来就会略过它们
      if (entry.type === 'message' && entry.message?.role === 'system') continue;
      removable.add(entry.id);
    }
  }
  const kept = branch.filter((entry) => !removable.has(entry.id));
  const pruned = branch.length - kept.length;

  const sessionId = randomUUID();
  const now = new Date().toISOString();
  const fileName = `${now.replace(/[:.]/g, '-')}_${sessionId}.jsonl`;
  const targetPath = join(dirname(sourcePath), fileName);

  const usedIds = new Set(kept.map((entry) => entry.id));
  const makeId = makeIdFactory(usedIds);
  const branchIds = new Set(branch.map((entry) => entry.id));
  const byId = new Map(branch.map((entry) => [entry.id, entry]));

  const lines = [
    JSON.stringify({
      type: 'session',
      version: header.version ?? 3,
      id: sessionId,
      timestamp: now,
      cwd: header.cwd,
      parentSession: sourcePath,
    }),
  ];

  // 副本里分支首条的 parentId 必须断开；剔除条目后其余条目重指向前一条，保持单链完整
  kept.forEach((entry, index) => {
    lines.push(JSON.stringify({ ...entry, parentId: index === 0 ? null : kept[index - 1].id }));
  });

  let parentId = kept[kept.length - 1].id;
  const applied = [];
  const skipped = [];
  if (pruned > 0) applied.push({ kind: 'prune', removed: pruned });

  const sectionEdits = Object.entries(edits?.sections ?? {});
  if (sectionEdits.length > 0) {
    const patch = {};
    for (const [name, value] of sectionEdits) patch[name] = value === null ? null : String(value);
    const entry = {
      type: 'message',
      id: makeId(),
      parentId,
      timestamp: now,
      message: { role: 'system', content: '', sections: patch, timestamp: Date.now() },
    };
    lines.push(JSON.stringify(entry));
    parentId = entry.id;
    applied.push({ kind: 'system', names: Object.keys(patch) });
  }

  for (const [targetId, edit] of Object.entries(edits?.messages ?? {})) {
    const target = byId.get(targetId);
    if (!target || !branchIds.has(targetId)) {
      skipped.push({ entryId: targetId, reason: '不在当前分支' });
      continue;
    }
    if (compaction && compaction.skipped.has(targetId)) {
      skipped.push({ entryId: targetId, reason: '已被压缩摘要替代' });
      continue;
    }
    if (target.type !== 'message') {
      skipped.push({ entryId: targetId, reason: '不是消息条目' });
      continue;
    }
    const blocked = editVerdict(target.message, edit);
    if (blocked) {
      skipped.push({ entryId: targetId, reason: blocked });
      continue;
    }
    const entry = {
      type: 'context_edit',
      id: makeId(),
      parentId,
      timestamp: now,
      targetId,
      replacement: edit?.remove ? null : { content: replacementContent(target.message.content, edit) },
    };
    lines.push(JSON.stringify(entry));
    parentId = entry.id;
    applied.push({ kind: 'message', entryId: targetId, remove: Boolean(edit?.remove) });
  }

  if (applied.length === 0) {
    throw new Error(skipped.length > 0 ? '所有编辑都无法应用' : '没有需要应用的编辑');
  }

  writeFileSync(targetPath, lines.join('\n') + '\n', { encoding: 'utf8' });

  try {
    const entryCount = verifyCopy(targetPath, sessionId);
    return { path: targetPath, sessionId, entryCount, applied, skipped };
  } catch (error) {
    try {
      unlinkSync(targetPath);
    } catch {
      // 删除失败不掩盖原始校验错误
    }
    throw error;
  }
}
