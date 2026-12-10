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

// 可编辑性由协议约束决定，不是内容判断：改动会破坏 tool_call 配对或 system 结构的，一律只读
function classify(message) {
  if (!message || typeof message !== 'object') return { editable: false, reason: '非消息条目', tools: [] };
  const tools = toolNamesOf(message);
  const verdict = (reason) => ({ editable: false, reason, tools });
  if (message.role === 'system') return verdict('系统提示');
  if (message.role === 'toolResult') return verdict('工具结果');
  if (message.role !== 'user' && message.role !== 'assistant') return verdict('不支持的消息类型');
  const blocks = blocksOf(message.content);
  if (blocks.some((block) => block?.type === 'image')) return verdict('含图片');
  if (blocks.some((block) => block?.type === 'toolCall' || block?.type === 'tool_call')) return verdict('含工具调用');
  const texts = blocks.filter((block) => block?.type === TEXT);
  if (texts.length === 0) return verdict('无文本');
  if (texts.length > 1) return { editable: false, reason: '多个文本段', tools };
  return { editable: true, reason: null, tools };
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

export function readContext(sessionFile, leafId) {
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
    index += 1;
    const { editable, reason, tools } = classify(entry.message);
    messages.push({
      entryId: entry.id,
      index,
      role: entry.message?.role ?? 'unknown',
      timestamp: entry.timestamp ?? entry.message?.timestamp ?? null,
      text: textOf(entry.message?.content),
      editable,
      reason,
      tools,
    });
  }

  return {
    sessionFile,
    sessionId: header.id,
    cwd: header.cwd ?? null,
    leafId: branch[branch.length - 1]?.id ?? null,
    header,
    branch,
    system: {
      sections: [...sections].map(([name, text]) => ({ name, text, length: text.length })),
      forcedContent: contentParts.length > 0 ? contentParts.join('\n') : null,
    },
    messages,
  };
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

// 只替换 text block，thinking 与其它块原样保留；多 text block 的消息已在 classify 阶段排除
function replacementContent(originalContent, newText) {
  if (typeof originalContent === 'string') return newText;
  const out = [];
  let placed = false;
  for (const block of blocksOf(originalContent)) {
    if (block?.type === TEXT) {
      if (placed) continue;
      out.push({ ...block, text: newText });
      placed = true;
      continue;
    }
    out.push(block);
  }
  if (!placed) out.unshift({ type: TEXT, text: newText });
  return out;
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
 * 任何一步失败都删除副本，原文件始终只读。
 * @param {{ sourcePath: string, header: any, branch: any[], edits: { sections?: Record<string, string|null>, messages?: Record<string, { text?: string, remove?: boolean }> } }} input
 */
export function writeEditedCopy({ sourcePath, header, branch, edits }) {
  if (branch.length === 0) throw new Error('当前分支为空，没有可复制的上下文');

  const sessionId = randomUUID();
  const now = new Date().toISOString();
  const fileName = `${now.replace(/[:.]/g, '-')}_${sessionId}.jsonl`;
  const targetPath = join(dirname(sourcePath), fileName);

  const usedIds = new Set(branch.map((entry) => entry.id));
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

  // 分支第一条的 parentId 指向原文件里的节点，副本里不存在，必须断开
  branch.forEach((entry, index) => {
    lines.push(JSON.stringify(index === 0 ? { ...entry, parentId: null } : entry));
  });

  let parentId = branch[branch.length - 1].id;
  const applied = [];
  const skipped = [];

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
    if (target.type !== 'message') {
      skipped.push({ entryId: targetId, reason: '不是消息条目' });
      continue;
    }
    const { editable } = classify(target.message);
    if (!editable && !edit?.remove) {
      skipped.push({ entryId: targetId, reason: '该消息不可编辑' });
      continue;
    }
    const entry = {
      type: 'context_edit',
      id: makeId(),
      parentId,
      timestamp: now,
      targetId,
      replacement: edit?.remove ? null : { content: replacementContent(target.message.content, String(edit?.text ?? '')) },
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
