export interface SessionEntry {
  id: string;
  parentId?: string | null;
  type: string;
  timestamp?: string;
  message?: { role?: string; content?: unknown };
}

export interface TreeNode {
  entry: SessionEntry;
  children: TreeNode[];
  label?: string;
}

export interface TreeItem {
  id: string;
  label: string;
  hint?: string;
  depth: number;
  current: boolean;
  disabled: boolean;
}

const ENTRY_LABELS: Record<string, string> = {
  compaction: '（上下文压缩点）',
  branch_summary: '（分支摘要）',
  model_change: '（切换模型）',
  thinking_level_change: '（切换思考等级）',
  session_info: '（会话信息）',
};

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? flat.slice(0, max) + '…' : flat;
}

function entryText(entry: SessionEntry): string {
  if (entry.type !== 'message') return ENTRY_LABELS[entry.type] ?? `（${entry.type}）`;
  const role = entry.message?.role;
  const content = entry.message?.content;
  let text = '';
  if (typeof content === 'string') text = content;
  else if (Array.isArray(content)) {
    text = content
      .map((block) => {
        const item = block as { type?: string; text?: unknown };
        return item?.type === 'text' && typeof item.text === 'string' ? item.text : '';
      })
      .join(' ');
  }
  if (role === 'bashExecution') {
    const command = (entry.message as { command?: unknown })?.command;
    return clip(`! ${typeof command === 'string' ? command : ''}`, 76);
  }
  if (role === 'user') return clip(text, 76) || '（空提问）';
  if (role === 'assistant') return '助手回复';
  return role ? `（${role}）` : '（消息）';
}

function walk(nodes: TreeNode[], depth: number, leafId: string | null, out: TreeItem[], limit: number): void {
  for (const node of nodes) {
    if (out.length >= limit) {
      out.push({ id: '__more__', label: '… 还有更多节点未显示', depth, current: false, disabled: true });
      return;
    }
    const entry = node.entry;
    const isLeaf = entry.id === leafId;
    const forkable = entry.type === 'message' && entry.message?.role === 'user' && !isLeaf;
    const branches = node.children.length;
    out.push({
      id: entry.id,
      label: entryText(entry),
      hint: branches > 1 ? `${branches} 个分支` : node.label,
      depth,
      current: isLeaf,
      disabled: !forkable,
    });
    if (branches === 0) continue;
    // 线性对话不缩进，只在真正的分叉处多给一层，避免长会话缩进过头
    const next = Math.min(depth + (branches > 1 ? 1 : 0), 6);
    walk(node.children, next, leafId, out, limit);
  }
}

export function flattenTree(tree: TreeNode[], leafId: string | null, limit = 240): TreeItem[] {
  const out: TreeItem[] = [];
  walk(tree ?? [], 0, leafId, out, limit);
  return out;
}
