import type { BridgeStatus, EnvReport, UpdateInfo } from '../lib/ipc.ts';
import { UpdateBadge } from './icons.tsx';
import type { AppState } from '../state/store.ts';

export function StatusBar({
  bridge,
  env,
  piVersion,
  update,
  state,
}: {
  bridge: BridgeStatus | null;
  env: EnvReport | null;
  piVersion: string | null;
  update: UpdateInfo | null;
  state: AppState;
}) {
  const tokens = state.messages.reduce((sum, message) => sum + (message.usage?.totalTokens ?? 0), 0);
  const tone = bridge?.error ? 'is-bad' : bridge?.running ? 'is-ok' : 'is-idle';
  const bridgeText = bridge?.error
    ? '桥接出错'
    : bridge?.running
      ? `桥接 pid ${bridge.pid}`
      : '桥接未连接';

  return (
    <footer className="statusbar">
      <span className="status-cell status-cell--wide status-bridge" title={bridge?.error ?? undefined}>
        <span className={'dot ' + tone} />
        {bridgeText}
      </span>
      <span className="sep">·</span>
      <span className="status-cell status-pi">
        pi {piVersion ?? '—'}
        {update?.newer && (
          <span className="status-update" title={`pi ${update.latest} 可用`} aria-label={`pi ${update.latest} 可用`}>
            <UpdateBadge size={12} />
          </span>
        )}
      </span>
      <span className="sep">·</span>
      <span className="status-cell">node {env?.nodeVersion ?? '未知'}</span>
      {tokens > 0 && (
        <>
          <span className="sep">·</span>
          <span className="status-cell">{tokens} tok</span>
        </>
      )}
      <span className="grow" />
      <span className="status-cell status-cell--wide status-cell--end">{state.status}</span>
    </footer>
  );
}
