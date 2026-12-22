// 桥接与 UI 共用的协议契约：只允许放纯常量与类型，不得 import node: 或任何运行时模块

export const Method = Object.freeze({
  OPEN: 'open',
  PROMPT: 'prompt',
  BASH: 'bash',
  ABORT: 'abort',
  ABORT_BASH: 'abort_bash',
  STATE: 'state',
  CLOSE: 'close',
  LIST: 'list',
  SESSIONS: 'sessions',
  HISTORY: 'history',
  MESSAGES: 'messages',
  META: 'meta',
  SET_MODEL: 'set_model',
  SET_THINKING: 'set_thinking',
  SET_NAME: 'set_name',
  COMPACT: 'compact',
  EXPORT: 'export',
  STATS: 'stats',
  FORK_MESSAGES: 'fork_messages',
  FORK: 'fork',
  CLONE: 'clone',
  TREE: 'tree',
  CONTEXT_READ: 'context_read',
  CONTEXT_APPLY: 'context_apply',
  FILES: 'files',
  FS_LIST: 'fs_list',
  FS_RENAME: 'fs_rename',
  FS_DELETE: 'fs_delete',
  FS_INSPECT: 'fs_inspect',
  FS_IMAGE: 'fs_image',
  RENAME_SESSION: 'rename_session',
  DELETE_SESSION: 'delete_session',
  RESPOND_UI: 'respond_ui',
  UPDATE_CHECK: 'update_check',
  CONFIG_READ: 'config_read',
  CONFIG_WRITE: 'config_write',
  CONFIG_REVEAL: 'config_reveal',
  GUI_CONFIG_WRITE: 'gui_config_write',
  SYSTEM_READ: 'system_read',
  SYSTEM_WRITE: 'system_write',
});

// 写类方法：桥接失联时结果未知，调用方不得自动重放
export const MUTATING_METHODS = Object.freeze([
  Method.PROMPT,
  Method.BASH,
  Method.COMPACT,
  Method.EXPORT,
  Method.FORK,
  Method.CLONE,
  Method.CONTEXT_APPLY,
  Method.FS_RENAME,
  Method.FS_DELETE,
  Method.RENAME_SESSION,
  Method.DELETE_SESSION,
  Method.SET_NAME,
  Method.RESPOND_UI,
  Method.CONFIG_WRITE,
  Method.GUI_CONFIG_WRITE,
  Method.SYSTEM_WRITE,
]);

/**
 * @typedef {Object} BashResult
 * @property {string} output
 * @property {number | null} exitCode
 * @property {boolean} cancelled
 * @property {boolean} truncated
 * @property {string | null} [fullOutputPath]
 * @property {string | null} [fullOutputError]
 */

/**
 * 正在运行的 bash 命令快照（切回会话时恢复未结束的命令项）
 * @typedef {Object} BashRun
 * @property {string} command
 * @property {boolean} excludeFromContext
 * @property {string} output
 */

/**
 * 目录树单个条目：path 为绝对路径，hidden 表示点开头的名字
 * @typedef {Object} DirEntry
 * @property {string} name
 * @property {string} path
 * @property {boolean} isDir
 * @property {boolean} hidden
 */

/**
 * 对话中文件引用的解析结果：path 为项目内的绝对路径
 * @typedef {Object} FileRefInfo
 * @property {string} path
 * @property {string} name
 * @property {boolean} isDir
 * @property {boolean} image
 */

/**
 * @typedef {'global' | 'project'} ConfigScope
 */

/**
 * @typedef {Object} ConfigFileInfo
 * @property {string} path
 * @property {boolean} exists
 * @property {string | null} sha256
 * @property {number} size
 * @property {number} mtimeMs
 * @property {string} indentation
 * @property {string | null} error
 * @property {string | null} text
 * @property {Record<string, any> | null} doc
 */

/**
 * @typedef {Object} McpFileInfo
 * @property {string} path
 * @property {boolean} exists
 * @property {string | null} sha256
 * @property {string | null} error
 * @property {string[]} servers
 */

/**
 * @typedef {Object} ConfigResourceItem
 * @property {string} name
 * @property {'file' | 'dir'} kind
 * @property {string} path
 * @property {number} size
 * @property {number} mtimeMs
 */

/**
 * @typedef {Object} ConfigResourceDir
 * @property {string} path
 * @property {ConfigScope} scope
 * @property {boolean} exists
 * @property {string | null} error
 * @property {ConfigResourceItem[]} items
 */

/**
 * @typedef {'extensions' | 'skills' | 'prompts'} ConfigResourceKind
 */

/**
 * @typedef {Record<ConfigResourceKind, { global: ConfigResourceDir, project: ConfigResourceDir | null }>} ConfigResources
 */

/**
 * @typedef {'project' | 'global' | 'default'} ConfigSource
 */

/**
 * @typedef {Object} ConfigSchemaField
 * @property {string} [type]
 * @property {Array<string | number | boolean>} [enum]
 * @property {Array<string | number | boolean>} [consts]
 * @property {string} [description]
 * @property {any} [default]
 * @property {Record<string, ConfigSchemaField>} [properties]
 */

/**
 * @typedef {'agent' | 'project' | 'gui'} ConfigRevealTarget
 */

/**
 * GUI 自身的配置文件（~/.pi/gui/config.json）
 * @typedef {Object} GuiConfigInfo
 * @property {string} path
 * @property {boolean} exists
 * @property {string | null} error
 * @property {{ enabled: boolean, file: string | null }} log
 */

/**
 * @typedef {Object} ConfigSnapshot
 * @property {string} agentDir
 * @property {string} guiDir
 * @property {string | null} cwd
 * @property {string} piVersion
 * @property {string} nodeVersion
 * @property {string[]} internalModules
 * @property {string | null} logFile
 * @property {GuiConfigInfo} guiConfig
 * @property {{ global: ConfigFileInfo, project: ConfigFileInfo | null, effective: Record<string, any>, sources: Record<string, ConfigSource> }} settings
 * @property {{ global: McpFileInfo, project: McpFileInfo | null }} mcp
 * @property {Record<string, ConfigSchemaField>} schema
 * @property {Record<string, any>} defaults
 * @property {ConfigResources} resources
 */

/**
 * @typedef {'preamble' | 'agents'} SystemFileName
 */

/**
 * @typedef {'global' | 'project' | 'ancestor'} SystemAgentsScope
 */

/**
 * 系统提示文本文件（PREAMBLE.md / AGENTS.md 等上下文文件）
 * @typedef {Object} SystemFileInfo
 * @property {string} path
 * @property {boolean} exists
 * @property {string | null} text
 * @property {string | null} sha256
 * @property {number} size
 * @property {number} mtimeMs
 * @property {string | null} error
 */

/**
 * pi 会加载的一个 AGENTS 上下文文件；dir 为所属目录，path 为按优先级选中的实际文件
 * @typedef {Object} SystemAgentsFile
 * @property {SystemAgentsScope} scope
 * @property {string} dir
 * @property {SystemFileInfo} file
 */

/**
 * @typedef {Object} SystemFilesSnapshot
 * @property {SystemFileInfo} preamble
 * @property {SystemAgentsFile[]} agents 用户级 → 当前目录 → 上级目录（由近到远）
 */

/**
 * @typedef {Object} ConfigWriteResult
 * @property {boolean} ok
 * @property {string} path
 * @property {string} sha256
 * @property {string | null} backup
 */

/**
 * 工具提供者：builtin = pi 核心内置；codemode / tool-search = pi 内置扩展；extension = 其它扩展（会话记录不含扩展名）
 * @typedef {'builtin' | 'codemode' | 'tool-search' | 'extension'} RuntimeToolProvider
 */

/**
 * @typedef {Object} RuntimeTool
 * @property {string} name
 * @property {string} description
 * @property {RuntimeToolProvider} provider
 */

/**
 * @typedef {'direct' | 'codemode' | 'tool_search'} RuntimeMcpReach
 */

/**
 * @typedef {Object} RuntimeMcpServer
 * @property {string} name
 * @property {RuntimeMcpReach} reach
 * @property {string | null} description
 * @property {string[]} tools
 */

/**
 * @typedef {Object} RuntimeInfo
 * @property {RuntimeTool[]} tools
 * @property {RuntimeMcpServer[]} mcpServers
 * @property {number} mcpOmitted
 */
