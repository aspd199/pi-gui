import { IconButton } from './IconButton.tsx';
import { ScrollText } from './icons.tsx';

export function Header({
  title,
  cwd,
  logsOpen,
  onToggleLogs,
}: {
  title: string;
  cwd?: string;
  logsOpen: boolean;
  onToggleLogs: () => void;
}) {
  return (
    <header className="header">
      <div className="header-leading">
        <div className="header-title">
          <div className="header-title-row">
            <h1 title={title}>{title}</h1>
          </div>
          {cwd && (
            <div className="header-path-row">
              <p title={cwd}>{cwd}</p>
            </div>
          )}
        </div>
      </div>

      <nav className="header-tools" aria-label="会话工具">
        <IconButton label="桥接日志" active={logsOpen} onClick={onToggleLogs}>
          <ScrollText />
        </IconButton>
      </nav>
    </header>
  );
}
