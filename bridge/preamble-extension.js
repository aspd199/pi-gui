/**
 * 新建会话时把系统提示的 preamble 段替换为 ~/.pi/gui/PREAMBLE.md 的内容，其余段落保持原样。
 * 文件不存在时保持 pi 原有 preamble；文件存在但内容为空时同样替换为空。
 * 仅通过 before_agent_start 的 systemPromptOptions 生效，不改 pi 内部文件。
 *
 * 新建时会往会话写入一条 gui-preamble 自定义条目，保存当时读到的文本（可为空串）；
 * 之后恢复/分叉该会话沿用会话里已生效的 preamble 分段（含上下文面板的编辑），不再重新读文件，旧会话不受影响。
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const MARKER = 'gui-preamble';

/** 文件不存在或读取失败返回 null；文件存在则返回去空白后的文本，可为空串 */
function readPreamble(file) {
  if (!file) return null;
  try {
    return fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').trim();
  } catch {
    return null;
  }
}

/** 会话中记录的 preamble（空串表示显式替换为空）；没有记录返回 undefined */
function markerText(entries) {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    if (
      entry?.type === 'custom' &&
      entry.customType === MARKER &&
      typeof entry.data?.text === 'string'
    ) {
      return entry.data.text;
    }
  }
  return undefined;
}

/** 按 pi 的重放规则合并系统消息里的 sections：同名覆盖，null 删除 */
function currentSections(messages) {
  const sections = {};
  for (const message of messages ?? []) {
    if (message?.role !== 'system') continue;
    for (const [name, value] of Object.entries(message.sections ?? {})) {
      if (value === null) delete sections[name];
      else sections[name] = String(value);
    }
  }
  return sections;
}

function unwrapSection(section, name) {
  if (typeof section !== 'string') return null;
  const open = `<${name}>\n`;
  const close = `\n</${name}>`;
  if (!section.startsWith(open) || !section.endsWith(close)) return null;
  return section.slice(open.length, section.length - close.length);
}

export default async function preambleExtension(pi) {
  let builder = null;

  pi.on('before_agent_start', async (event, ctx) => {
    const file = process.env.PI_GUI_PREAMBLE_FILE;
    if (!file) return;

    const entries = ctx.sessionManager.getEntries();
    // 会话里已生效的 preamble 分段优先：首次替换写入的值、pi 运行时同步的分段，
    // 以及用户在上下文面板编辑后应用到副本的分段，都以此为准，避免每轮开始被改回旧文本
    const current = currentSections(ctx.sessionManager.buildSessionProjection().messages);
    let text = typeof current.preamble === 'string' ? current.preamble : undefined;
    if (text === undefined) {
      const isNew =
        process.env.PI_GUI_SESSION_NEW === '1' ||
        !entries.some((entry) => entry?.type === 'message');
      if (!isNew) return;
      const loaded = readPreamble(file);
      if (loaded === null) return;
      text = loaded;
      pi.appendEntry(MARKER, { text });
    }

    const root = process.env.PI_GUI_PI_ROOT;
    if (!root) return;
    if (!builder) {
      builder = await import(pathToFileURL(path.join(root, 'dist', 'core', 'system-prompt.js')).href);
    }

    const options = event.systemPromptOptions;
    const original = builder.buildSystemPromptSections(options);
    const preserved = {};
    for (const name of ['tools', 'rules', 'docs']) {
      const inner = unwrapSection(original[name], name);
      if (inner !== null) preserved[name] = inner;
    }
    // pi 仅把真值 customPrompt 当作自定义 preamble，空串会回落默认文本；用空白占位保持空 preamble
    options.customPrompt = text || ' ';
    options.sections = { ...(options.sections ?? {}), ...preserved };
  });
}
