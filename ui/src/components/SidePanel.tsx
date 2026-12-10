import type { CSSProperties, ReactNode } from 'react';

export interface SidePanelItem {
  id: string;
  title: string;
  icon: ReactNode;
  /** 当前状态下是否可用；不可用的面板不进标签条，内容也不渲染 */
  available: boolean;
  render: () => ReactNode;
}

export function SidePanel({
  width,
  items,
  activeId,
  onSelect,
}: {
  width: number;
  items: SidePanelItem[];
  activeId: string;
  onSelect: (id: string) => void;
}) {
  const visible = items.filter((item) => item.available);
  // 记住的面板不可用时退回第一个可用面板，面板内容随会话状态自动切换
  const active = visible.find((item) => item.id === activeId) ?? visible[0] ?? null;

  return (
    <aside
      className="side-panel"
      style={{ '--side-panel-w': `${width}px` } as CSSProperties}
      aria-label="右侧栏"
    >
      <div className="side-panel-head">
        <div className="side-panel-tabs" role="tablist">
          {visible.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={item.id === active?.id}
              className={'side-panel-tab' + (item.id === active?.id ? ' is-active' : '')}
              onClick={() => onSelect(item.id)}
            >
              {item.icon}
              <span>{item.title}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="side-panel-body" role="tabpanel">
        {active ? active.render() : <p className="panel-note">当前没有可显示的面板</p>}
      </div>
    </aside>
  );
}
