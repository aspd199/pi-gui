export type BuiltinAction =
  | 'compact'
  | 'model'
  | 'thinking'
  | 'name'
  | 'new'
  | 'copy'
  | 'export'
  | 'stats'
  | 'fork'
  | 'clone'
  | 'resume'
  | 'tree';

export interface BuiltinCommand {
  name: string;
  description: string;
  argHint?: string;
  action: BuiltinAction;
}

// 只收 RPC 有对应接口的命令，取舍理由见 NOTES「slash 命令只露 12 条」
export const BUILTIN_COMMANDS: BuiltinCommand[] = [
  { name: 'compact', description: '压缩上下文，可跟一段要保留的重点', argHint: '[说明]', action: 'compact' },
  { name: 'model', description: '切换模型，带 provider/model；不带参数列出可用模型', argHint: '[provider/model]', action: 'model' },
  { name: 'thinking', description: '设置思考等级；不带参数列出可选等级', argHint: '[等级]', action: 'thinking' },
  { name: 'name', description: '给当前会话改名', argHint: '<名称>', action: 'name' },
  { name: 'new', description: '新建一个会话', action: 'new' },
  { name: 'copy', description: '复制最后一条助手回复', action: 'copy' },
  { name: 'export', description: '把当前会话导出为 HTML', action: 'export' },
  { name: 'session', description: '查看消息数、token 与上下文占用', action: 'stats' },
  { name: 'fork', description: '从某条历史提问分叉出新会话', action: 'fork' },
  { name: 'clone', description: '在当前节点复制一份会话', action: 'clone' },
  { name: 'resume', description: '切换到本项目的另一个会话', action: 'resume' },
  { name: 'tree', description: '查看会话树，可回到任意历史节点', action: 'tree' },
];

export interface ParsedBuiltin extends BuiltinCommand {
  arg: string;
}

// 只放行 prompt 模板与技能命令；扩展命令在 RPC 下没有稳定的界面约定
export function isRuntimeCommandAllowed(source: string): boolean {
  return source === 'prompt' || source === 'skill';
}

export function parseBuiltin(text: string): ParsedBuiltin | null {
  const match = /^\/([a-zA-Z][\w-]*)(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!match) return null;
  const command = BUILTIN_COMMANDS.find((item) => item.name === match[1]);
  if (!command) return null;
  return { ...command, arg: (match[2] ?? '').trim() };
}

// 与 pi TUI 相同：! 执行并记入上下文，!! 执行但不进入模型上下文；只有前缀没有命令时按普通消息处理
export interface BashInput {
  command: string;
  excludeFromContext: boolean;
}

export function parseBashInput(text: string): BashInput | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('!')) return null;
  const excludeFromContext = trimmed.startsWith('!!');
  const command = (excludeFromContext ? trimmed.slice(2) : trimmed.slice(1)).trim();
  return command ? { command, excludeFromContext } : null;
}
