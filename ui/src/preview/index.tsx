import { useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { createRoot } from 'react-dom/client';
import 'highlight.js/styles/github.css';
import '../styles.css';
import { Header } from '../components/Header.tsx';
import { IconButton } from '../components/IconButton.tsx';
import { SidePanel, type SidePanelItem } from '../components/SidePanel.tsx';
import { SessionList, type Project } from '../components/SessionList.tsx';
import { SessionPanel, type ExtensionIssue } from '../components/panels/SessionPanel.tsx';
import { StartupPanel } from '../components/panels/StartupPanel.tsx';
import { ContextPanel } from '../components/panels/ContextPanel.tsx';
import { ContextEdit, PanelLeft, PanelLeftClose, Rocket, Session } from '../components/icons.tsx';
import { StatusBar } from '../components/StatusBar.tsx';
import { initialState } from '../state/store.ts';
import type {
  BridgeStatus,
  ContextSnapshot,
  EnvReport,
  MetaInfo,
  SessionSummary,
  StartupInfo,
  UpdateInfo,
} from '../lib/ipc.ts';

const env: EnvReport = {
  platform: 'win32 x64',
  node: 'C:\\Program Files\\nodejs\\node.exe',
  nodeVersion: 'v22.18.0',
  pi: 'C:\\Users\\Administrator\\AppData\\Local\\pnpm\\pi.cmd',
  script: 'D:\\AI\\Pi\\pi-gui\\bridge\\host.js',
  scriptOk: true,
  home: 'C:\\Users\\Administrator',
};

const bridge: BridgeStatus = {
  running: true,
  pid: 18244,
  node: env.node,
  script: env.script,
  error: null,
  restarts: 0,
};

const piShim = 'C:\\Users\\Administrator\\AppData\\Local\\pnpm\\pi.cmd';
const piVersion = '1.7.0';
const cwd = 'D:\\AI\\Pi\\pi-gui';

const meta: MetaInfo = {
  model: { id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5', provider: 'anthropic', images: true, reasoning: true },
  thinkingLevel: 'medium',
  models: [],
  thinkingLevels: ['off', 'low', 'medium', 'high'],
  commands: [
    {
      name: 'skill:bwiki',
      description: 'BWiki 平台规范与操作向导：硬约束红线、权限与审核、编辑语法',
      source: 'skill',
      sourceInfo: {
        path: 'C:\\Users\\Administrator\\.pi\\agent\\skills\\bwiki\\SKILL.md',
        source: 'user',
        scope: 'global',
        origin: 'skill',
      },
    },
    {
      name: 'skill:shell-guide',
      description: 'shell 命令转义与跨平台规范',
      source: 'skill',
      sourceInfo: {
        path: 'C:\\Users\\Administrator\\.pi\\agent\\skills\\shell-guide\\SKILL.md',
        source: 'user',
        scope: 'global',
        origin: 'skill',
      },
    },
    {
      name: 'review',
      description: '按项目约定审一遍当前改动',
      source: 'prompt',
      sourceInfo: { path: 'D:\\AI\\Pi\\pi-gui\\.pi\\prompts\\review.md', source: 'project', scope: 'project', origin: 'prompt' },
    },
    {
      name: 'plan',
      description: '拆解任务并给出执行顺序',
      source: 'prompt',
      sourceInfo: { path: 'D:\\AI\\Pi\\pi-gui\\.pi\\prompts\\plan.md', source: 'project', scope: 'project', origin: 'prompt' },
    },
    {
      name: 'compact-now',
      description: '立即压缩当前上下文',
      source: 'extension',
      sourceInfo: { path: 'C:\\Users\\Administrator\\.pi\\agent\\extensions\\compact.ts', source: 'user', scope: 'global', origin: 'extension' },
    },
  ],
  runtime: {
    tools: [
      { name: 'read', description: 'Read the contents of a file. Supports text files and images.', provider: 'builtin' },
      { name: 'bash', description: 'Execute a bash command in the current working directory.', provider: 'builtin' },
      { name: 'edit', description: 'Edit a single file using exact text replacement.', provider: 'builtin' },
      { name: 'codemode', description: 'Run JavaScript that calls other tools.', provider: 'codemode' },
    ],
    mcpServers: [
      {
        name: 'mcp__bwiki_mcp_server',
        reach: 'codemode',
        description: 'Tools and resources for working with BWiki wikis.',
        tools: [],
      },
      { name: 'mcp__headroom', reach: 'codemode', description: null, tools: [] },
      { name: 'mcp__docs', reach: 'direct', description: null, tools: ['search', 'read'] },
    ],
    mcpOmitted: 0,
  },
  session: {
    sessionId: '9f3c1d7e-2b44-4a18-8f0c-77a1d5e6b902',
    sessionFile: 'C:\\Users\\Administrator\\.pi\\agent\\sessions\\-D-AI-Pi-pi-gui\\2026-12-05T07-42-10-331Z_9f3c1d7e.jsonl',
    sessionName: '右侧栏面板重构',
    messageCount: 38,
    pendingMessageCount: 0,
    autoCompaction: true,
    steeringMode: 'one-at-a-time',
    followUpMode: 'all',
    streaming: false,
    compacting: false,
  },
  stats: {
    tokens: { input: 41230, output: 12874, cacheRead: 186400, cacheWrite: 21450, total: 261954 },
    cost: 0.0418,
    context: { tokens: 63820, contextWindow: 200000, percent: 31.91 },
    messages: { user: 14, assistant: 16, total: 38 },
    toolCalls: 27,
    toolResults: 27,
  },
};

const startup: StartupInfo = {
  args: ['--mode', 'rpc', '--session', '9f3c1d7e'],
  cwd,
  startedAt: Date.now() - 812,
  readyAt: Date.now(),
  durationMs: 812,
  resumed: true,
};

const update: UpdateInfo = {
  current: '1.7.0',
  latest: '1.8.0',
  newer: true,
  checkedAt: Date.now(),
  error: null,
};

const issues: ExtensionIssue[] = [
  {
    seq: 1,
    at: Date.now() - 120000,
    extensionPath: 'C:\\Users\\Administrator\\.pi\\agent\\extensions\\git-status.ts',
    hook: 'onToolCall',
    error: 'spawn git ENOENT',
  },
];

const context: ContextSnapshot = {
  sessionFile: meta.session?.sessionFile ?? '',
  sessionId: meta.session?.sessionId ?? '',
  cwd,
  leafId: 'd4e8a1b2',
  compaction: null,
  system: {
    forcedContent: null,
    sections: [
      {
        name: 'preamble',
        length: 1842,
        text: 'You are pi, a coding agent. Work inside the project directory, keep changes minimal, and report results with evidence.',
      },
      {
        name: 'tools',
        length: 3201,
        text: '<tools>\nread_file(path, offset, limit)\nedit_file(path, old_string, new_string)\nrun_command(command)\n</tools>',
      },
      { name: 'cwd', length: 28, text: `Working directory: ${cwd}` },
      {
        name: 'contextFiles',
        length: 640,
        text: 'AGENTS.md: 项目代码禁止非必要注释。临时文件放 %temp%。',
      },
    ],
  },
  messages: [
    {
      entryId: 'a1b2c3d4',
      index: 1,
      role: 'user',
      timestamp: new Date(Date.now() - 5400000).toISOString(),
      text: '给右侧栏加一个上下文编辑面板，我自己编辑，不要 AI 参与。',
      editable: true,
      reason: null,
      tools: [],
      compacted: false,
      blocks: [
        {
          index: 0,
          type: 'text',
          text: '给右侧栏加一个上下文编辑面板，我自己编辑，不要 AI 参与。',
          editable: true,
          reason: null,
        },
      ],
    },
    {
      entryId: 'b2c3d4e5',
      index: 2,
      role: 'assistant',
      timestamp: new Date(Date.now() - 5300000).toISOString(),
      text: '方案分三层：系统提示按 section 编辑，对话按消息编辑，条目层留到后面。副本用 clone 生成，原会话不动。',
      editable: true,
      reason: null,
      tools: [],
      compacted: false,
      blocks: [
        {
          index: 0,
          type: 'text',
          text: '方案分三层：系统提示按 section 编辑，对话按消息编辑，条目层留到后面。副本用 clone 生成，原会话不动。',
          editable: true,
          reason: null,
        },
      ],
    },
    {
      entryId: 'c3d4e5f6',
      index: 3,
      role: 'assistant',
      timestamp: new Date(Date.now() - 5200000).toISOString(),
      text: '',
      editable: false,
      reason: '无文本',
      tools: ['read', 'bash'],
      compacted: false,
      blocks: [
        {
          index: 0,
          type: 'toolCall',
          text: 'read({"path":"bridge/context.js"})',
          editable: false,
          reason: '工具调用',
        },
        {
          index: 1,
          type: 'toolCall',
          text: 'bash({"command":"pnpm typecheck"})',
          editable: false,
          reason: '工具调用',
        },
      ],
    },
    {
      entryId: 'd4e5f6a7',
      index: 4,
      role: 'toolResult',
      timestamp: new Date(Date.now() - 5150000).toISOString(),
      text: 'bridge/context.js\nbridge/pi-session.js\nui/src/components/panels/ContextPanel.tsx',
      editable: false,
      reason: '工具结果',
      tools: ['read'],
      compacted: false,
      blocks: [
        {
          index: 0,
          type: 'text',
          text: 'bridge/context.js\nbridge/pi-session.js\nui/src/components/panels/ContextPanel.tsx',
          editable: false,
          reason: '工具结果',
        },
      ],
    },
  ],
};

const projects: Project[] = [{ cwd, addedAt: Date.now() - 86400000 }];const sessions: SessionSummary[] = [
  {
    id: '9f3c1d7e-2b44-4a18-8f0c-77a1d5e6b902',
    path: 'C:\\Users\\Administrator\\.pi\\agent\\sessions\\-D-AI-Pi-pi-gui\\2026-12-05T07-42-10-331Z_9f3c1d7e.jsonl',
    cwd,
    name: '右侧栏面板重构',
    created: new Date(Date.now() - 5400000).toISOString(),
    modified: new Date(Date.now() - 120000).toISOString(),
    messageCount: 38,
    preview: '把启动信息和会话信息拆成两个面板',
  },
  {
    id: 'b21a44c0-9e77-4c2b-9a51-3f0d8e5b7c14',
    path: 'C:\\Users\\Administrator\\.pi\\agent\\sessions\\-D-AI-Pi-pi-gui\\2026-12-04T15-08-22-004Z_b21a44c0.jsonl',
    cwd,
    name: null,
    created: new Date(Date.now() - 90000000).toISOString(),
    modified: new Date(Date.now() - 7200000).toISOString(),
    messageCount: 12,
    preview: '修一下桥接层的类型错误',
  },
];

function Preview() {
  const [active, setActive] = useState('startup');
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sideOpen, setSideOpen] = useState(true);
  const [sidebarWidth, setSidebarWidth] = useState(260);
  const [sideWidth, setSideWidth] = useState(340);
  const [resizing, setResizing] = useState(false);
  const [query, setQuery] = useState('');

  const items: SidePanelItem[] = [
    {
      id: 'startup',
      title: '启动信息',
      icon: <Rocket />,
      available: true,
      render: () => (
        <StartupPanel
          guiVersion="0.2.0"
          env={env}
          bridge={bridge}
          piVersion={piVersion}
          piShim={piShim}
          hasSession
          meta={meta}
          update={update}
        />
      ),
    },
    {
      id: 'session',
      title: '会话',
      icon: <Session />,
      available: true,
      render: () => (
        <SessionPanel
          title="右侧栏面板重构"
          cwd={cwd}
          opening={false}
          streaming={false}
          startup={startup}
          meta={meta}
          issues={issues}
        />
      ),
    },
    {
      id: 'context',
      title: '上下文',
      icon: <ContextEdit />,
      available: true,
      render: () => (
        <ContextPanel
          context={context}
          loading={false}
          error={null}
          busy={false}
          streaming={false}
          onReload={() => undefined}
          onApply={() => undefined}
        />
      ),
    },
  ];

  // 与 App.tsx 同样的拖拽逻辑，用来核对两侧把手的手感是否一致
  const startResize = (event: ReactPointerEvent<HTMLDivElement>, side: 'left' | 'right') => {
    const handle = event.currentTarget;
    const startX = event.clientX;
    const startWidth = side === 'left' ? sidebarWidth : sideWidth;
    handle.setPointerCapture(event.pointerId);
    setResizing(true);
    const onMove = (move: PointerEvent) => {
      const delta = side === 'left' ? move.clientX - startX : startX - move.clientX;
      const next = Math.round(Math.min(560, Math.max(200, startWidth + delta)));
      if (side === 'left') setSidebarWidth(next);
      else setSideWidth(next);
    };
    const stop = () => {
      setResizing(false);
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', stop);
      handle.removeEventListener('pointercancel', stop);
    };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', stop);
    handle.addEventListener('pointercancel', stop);
  };

  return (
    <div
      className={'shell' + (sidebarOpen ? '' : ' is-collapsed') + (resizing ? ' is-resizing' : '')}
      style={{ '--sidebar-w': `${sidebarWidth}px` } as CSSProperties}
    >
      <IconButton
        className="shell-toggle"
        label={sidebarOpen ? '收起侧栏' : '展开侧栏'}
        onClick={() => setSidebarOpen((value) => !value)}
      >
        {sidebarOpen ? <PanelLeftClose /> : <PanelLeft />}
      </IconButton>

      <div className="shell-sidebar" aria-hidden={!sidebarOpen}>
        <SessionList
          sessions={sessions}
          projects={projects}
          currentId={sessions[0]?.id ?? null}
          currentCwd={cwd}
          loading={false}
          query={query}
          onQuery={setQuery}
          onSelect={() => undefined}
          onNewSession={() => undefined}
          onAddProject={() => undefined}
          onRefresh={() => undefined}
          onRename={() => undefined}
          onDelete={() => undefined}
          onOpenFolder={() => undefined}
          onOpenSettings={() => undefined}
          onInsertPath={() => undefined}
          onNotice={() => undefined}
          onRenameEntry={async (_root, path, name) => `${path.replace(/[\\/][^\\/]*$/, '')}/${name}`}
          onDeleteEntry={async () => undefined}
          onRevealEntry={async () => undefined}
          onListDir={async (root) => [
            { name: 'src', path: `${root}/src`, isDir: true, hidden: false },
            { name: 'README.md', path: `${root}/README.md`, isDir: false, hidden: false },
          ]}
        />
      </div>

      {sidebarOpen && (
        <div
          className="split-handle"
          role="separator"
          aria-orientation="vertical"
          aria-valuenow={sidebarWidth}
          aria-valuemin={200}
          aria-valuemax={560}
          tabIndex={0}
          onPointerDown={(event) => startResize(event, 'left')}
        />
      )}

      <main className="workspace">
        <Header
          title="右侧栏面板重构"
          cwd={cwd}
          logsOpen={false}
          onToggleLogs={() => undefined}
          sideOpen={sideOpen}
          onToggleSide={() => setSideOpen((value) => !value)}
          context={meta.stats?.context ?? null}
          onOpenContext={() => {
            setSideOpen(true);
            setActive('session');
          }}
        />
        <div
          style={{
            display: 'flex',
            flex: '1 1 auto',
            alignItems: 'center',
            justifyContent: 'center',
            color: 'var(--ui-text-muted)',
            fontSize: 12,
          }}
        >
          主区域留空，只看三栏顶栏与两条分割线
        </div>
        <StatusBar bridge={bridge} env={env} piVersion={piVersion} update={update} state={initialState} />
      </main>

      {sideOpen && (
        <div
          className="split-handle"
          role="separator"
          aria-orientation="vertical"
          aria-label="调整右侧栏宽度"
          aria-valuenow={sideWidth}
          aria-valuemin={260}
          aria-valuemax={640}
          tabIndex={0}
          onPointerDown={(event) => startResize(event, 'right')}
        />
      )}

      {sideOpen && (
        <SidePanel width={sideWidth} items={items} activeId={active} onSelect={setActive} />
      )}
    </div>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('缺少 #root 挂载点');

createRoot(root).render(<Preview />);
