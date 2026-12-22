import { BridgeError, ErrorCode } from './errors.js';
import { searchFiles } from './files.js';
import { listDirectory, renameEntry, deleteEntry, inspectEntry, readImage } from './fs-tree.js';
import { listSessions, renameSession, deleteSession, assertExportPath } from './sessions.js';
import { readHistoryPage } from './session-history.js';
import { checkForUpdate } from './update-check.js';
import { readConfig, writeConfig, revealConfig, readSystemFiles, writeSystemFile } from './config.js';
import { writeGuiConfig } from './gui-config.js';
import { Method } from './contract.js';

export function response(id, result) {
  return { type: 'response', id, ok: true, result };
}

export function failure(id, error) {
  return {
    type: 'response',
    id,
    ok: false,
    error: error?.toJSON?.() ?? { code: 'UNKNOWN', message: String(error?.message ?? error) },
  };
}

export function event(sessionKey, payload) {
  return { type: 'event', sessionKey, event: payload };
}

/**
 * @param {any} manager
 * @param {{ onEvent?: (env: any) => void, piVersion?: string, onGuiConfigChanged?: () => void }} [options]
 */
export function createDispatcher(manager, { onEvent, piVersion, onGuiConfigChanged } = {}) {
  return async function dispatch(request) {
    const { id, method, params = {} } = /** @type {any} */ (request ?? {});
    switch (method) {
      case Method.OPEN: {
        const { onEvent: _ignored, ...options } = params.options ?? {};
        const session = await manager.open(params.key, {
          ...options,
          onEvent: onEvent ? (ev) => onEvent(event(params.key, ev)) : undefined,
        });
        return response(id, {
          key: session.key,
          sessionId: session.sessionId,
          state: session.state,
          queue: session.queue,
          bash: session.bashState,
          startup: session.startup ?? null,
        });
      }
      case Method.PROMPT: {
        const result = await manager.prompt(params.key, params.message, params.options);
        return response(id, result);
      }
      case Method.BASH: {
        return response(id, await manager.bash(params.key, params.command, params.options));
      }
      case Method.ABORT: {
        const session = manager.get(params.key);
        // 中断幂等：没有这个会话说明确实没在跑，报错只会给出一个点了没用的停止按钮
        if (!session) return response(id, { aborted: false, reason: 'no-session' });
        await session.abort();
        return response(id, { aborted: true });
      }
      case Method.ABORT_BASH: {
        const session = manager.get(params.key);
        if (!session) return response(id, { aborted: false });
        await session.abortBash();
        return response(id, { aborted: true });
      }
      case Method.STATE: {
        const session = manager.get(params.key);
        if (!session) throw new BridgeError(ErrorCode.BAD_STATE, '会话不存在: ' + params.key);
        return response(id, {
          state: session.state,
          sessionId: session.sessionId,
          queue: session.queue,
          bash: session.bashState,
          ui: session.uiState,
          pendingUi: session.pendingUi,
        });
      }
      case Method.CLOSE: {
        const closed = await manager.close(params.key);
        return response(id, { closed });
      }
      case Method.LIST:
        return response(id, { sessions: manager.list() });
      case Method.SESSIONS: {
        const sessions = await listSessions({
          cwd: params.cwd,
          sessionDir: params.sessionDir,
          limit: params.limit,
        });
        return response(id, { sessions });
      }
      case Method.HISTORY:
        return response(id, await readHistoryPage({
          path: params.path,
          before: params.before,
          limit: params.limit,
        }));
      case Method.MESSAGES: {
        const session = manager.get(params.key);
        if (!session) throw new BridgeError(ErrorCode.BAD_STATE, '会话不存在: ' + params.key);
        const messages = await session.getMessages();
        return response(id, { messages });
      }
      case Method.META: {
        const session = manager.get(params.key);
        if (!session) throw new BridgeError(ErrorCode.BAD_STATE, '会话不存在: ' + params.key);
        return response(id, await session.meta());
      }
      case Method.SET_MODEL: {
        const session = manager.get(params.key);
        if (!session) throw new BridgeError(ErrorCode.BAD_STATE, '会话不存在: ' + params.key);
        const model = await session.setModel(params.provider, params.model);
        return response(id, { model });
      }
      case Method.SET_THINKING: {
        const session = manager.get(params.key);
        if (!session) throw new BridgeError(ErrorCode.BAD_STATE, '会话不存在: ' + params.key);
        return response(id, await session.setThinking(params.level));
      }
      case Method.SET_NAME: {
        const session = manager.get(params.key);
        if (!session) throw new BridgeError(ErrorCode.BAD_STATE, '会话不存在: ' + params.key);
        return response(id, await session.setName(params.name));
      }
      case Method.COMPACT: {
        const session = manager.get(params.key);
        if (!session) throw new BridgeError(ErrorCode.BAD_STATE, '会话不存在: ' + params.key);
        // 压缩与 prompt 共用同一个 pi 进程，必须走同一条串行队列
        const result = await manager.enqueue(params.key, () => session.compact(params.instructions));
        return response(id, result);
      }
      case Method.EXPORT: {
        const session = manager.get(params.key);
        if (!session) throw new BridgeError(ErrorCode.BAD_STATE, '会话不存在: ' + params.key);
        // 路径由 WebView 提供，必须先限定在家目录 / 会话目录 / 工作目录之内
        const target = params.path ? assertExportPath(params.path) : undefined;
        return response(id, await session.exportHtml(target));
      }
      case Method.STATS: {
        const session = manager.get(params.key);
        if (!session) throw new BridgeError(ErrorCode.BAD_STATE, '会话不存在: ' + params.key);
        return response(id, await session.stats());
      }
      case Method.FORK_MESSAGES: {
        const session = manager.get(params.key);
        if (!session) throw new BridgeError(ErrorCode.BAD_STATE, '会话不存在: ' + params.key);
        return response(id, { messages: await session.forkMessages() });
      }
      case Method.FORK: {
        const session = manager.get(params.key);
        if (!session) throw new BridgeError(ErrorCode.BAD_STATE, '会话不存在: ' + params.key);
        // 分叉会切换会话文件，与 prompt 共用串行队列
        return response(id, await manager.enqueue(params.key, () => session.fork(params.entryId)));
      }
      case Method.CLONE: {
        const session = manager.get(params.key);
        if (!session) throw new BridgeError(ErrorCode.BAD_STATE, '会话不存在: ' + params.key);
        return response(id, await manager.enqueue(params.key, () => session.clone()));
      }
      case Method.TREE: {
        const session = manager.get(params.key);
        if (!session) throw new BridgeError(ErrorCode.BAD_STATE, '会话不存在: ' + params.key);
        return response(id, await session.tree());
      }
      case Method.CONTEXT_READ: {
        const session = manager.get(params.key);
        if (!session) throw new BridgeError(ErrorCode.BAD_STATE, '会话不存在: ' + params.key);
        return response(id, await session.contextRead());
      }
      case Method.CONTEXT_APPLY: {
        const session = manager.get(params.key);
        if (!session) throw new BridgeError(ErrorCode.BAD_STATE, '会话不存在: ' + params.key);
        // 写副本 + 切换会话，与 prompt 共用串行队列
        return response(id, await manager.enqueue(params.key, () => session.contextApply(params.edits)));
      }
      case Method.FILES: {
        const files = await searchFiles({ cwd: params.cwd, query: params.query, limit: params.limit });
        return response(id, { files });
      }
      case Method.FS_LIST: {
        const entries = await listDirectory({ root: params.root, dir: params.dir });
        return response(id, { entries });
      }
      case Method.FS_RENAME: {
        const result = await renameEntry({ root: params.root, path: params.path, name: params.name });
        return response(id, result);
      }
      case Method.FS_DELETE: {
        const result = await deleteEntry({ root: params.root, path: params.path });
        return response(id, result);
      }
      case Method.FS_INSPECT: {
        const file = await inspectEntry({ root: params.root, path: params.path });
        return response(id, { file });
      }
      case Method.FS_IMAGE: {
        const dataUrl = await readImage({ root: params.root, path: params.path });
        return response(id, { dataUrl });
      }
      case Method.RENAME_SESSION: {
        // 会话正在本进程里跑时必须经 pi 改名，否则文件里追加的名字会被 pi 的写入覆盖
        const running = manager.list().find((item) => item.sessionId === params.id);
        if (running) {
          const session = manager.get(running.key);
          if (!session) throw new BridgeError(ErrorCode.BAD_STATE, '会话不存在: ' + running.key);
          return response(id, await session.setName(params.name));
        }
        return response(id, await renameSession({ path: params.path, name: params.name }));
      }
      case Method.DELETE_SESSION: {
        // 会话正在本进程里跑时先关掉，否则 Windows 上文件被占用无法删除
        const running = manager.list().find((item) => item.sessionId === params.id);
        if (running) await manager.close(running.key);
        return response(id, await deleteSession({ path: params.path }));
      }
      case Method.RESPOND_UI: {
        const session = manager.get(params.key);
        if (!session) throw new BridgeError(ErrorCode.BAD_STATE, '会话不存在: ' + params.key);
        return response(id, await session.respondUi(params.id, params.response));
      }
      case Method.CONFIG_READ:
        return response(id, await readConfig({ cwd: params.cwd }));
      case Method.CONFIG_WRITE:
        return response(
          id,
          await writeConfig({
            scope: params.scope,
            file: params.file,
            cwd: params.cwd,
            patch: params.patch,
            doc: params.doc,
            base: params.base,
          }),
        );
      case Method.CONFIG_REVEAL:
        return response(id, await revealConfig({ target: params.target, cwd: params.cwd }));
      case Method.SYSTEM_READ:
        return response(id, await readSystemFiles({ cwd: params.cwd }));
      case Method.SYSTEM_WRITE:
        return response(
          id,
          await writeSystemFile({
            file: params.file,
            scope: params.scope,
            dir: params.dir,
            text: params.text,
            base: params.base,
            cwd: params.cwd,
          }),
        );
      case Method.GUI_CONFIG_WRITE: {
        const result = await writeGuiConfig(params.patch);
        onGuiConfigChanged?.();
        return response(id, result);
      }
      case Method.UPDATE_CHECK:
        return response(id, await checkForUpdate({ current: piVersion, force: Boolean(params.force) }));
      default:
        throw new BridgeError(ErrorCode.UNKNOWN, '未知方法: ' + String(method));
    }
  };
}
