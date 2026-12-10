import { useEffect, useMemo, useState } from 'react';
import type { ContextMessage, ContextSection, ContextSnapshot } from '../../lib/ipc.ts';

type Tab = 'system' | 'messages';

const ROLE_LABEL: Record<string, string> = {
  user: '用户',
  assistant: '助手',
  toolResult: '工具',
  system: '系统',
};

function preview(text: string, max = 64): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat || '（空）';
}

function count(value: number): string {
  return value.toLocaleString('zh-CN');
}

function SectionRow({
  section,
  value,
  changed,
  expanded,
  onToggle,
  onChange,
  onRevert,
}: {
  section: ContextSection;
  value: string;
  changed: boolean;
  expanded: boolean;
  onToggle: () => void;
  onChange: (text: string) => void;
  onRevert: () => void;
}) {
  return (
    <div className={'ctx-item' + (expanded ? ' is-open' : '')}>
      <button type="button" className="ctx-item-head" onClick={onToggle} aria-expanded={expanded}>
        <span className="ctx-caret" aria-hidden>
          {expanded ? '▾' : '▸'}
        </span>
        <span className="ctx-tag is-system">{section.name}</span>
        <span className="ctx-preview">{expanded ? '' : preview(section.text)}</span>
        <span className="ctx-len">{count(value.length)} 字</span>
        {changed && <span className="ctx-badge">已改</span>}
      </button>
      {expanded && (
        <div className="ctx-editor">
          <textarea
            className="ctx-textarea"
            value={value}
            spellCheck={false}
            onChange={(event) => onChange(event.target.value)}
          />
          <div className="ctx-actions">
            <span className="ctx-diff">
              {count(section.length)} → {count(value.length)} 字
            </span>
            <button type="button" className="ctx-link" onClick={onRevert} disabled={!changed}>
              还原
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function toolLabelOf(message: ContextMessage): string {
  return (message.tools ?? []).join('、');
}

function MessageRow({
  message,
  value,
  changed,
  expanded,
  onToggle,
  onChange,
  onRevert,
}: {
  message: ContextMessage;
  value: string;
  changed: boolean;
  expanded: boolean;
  onToggle: () => void;
  onChange: (text: string) => void;
  onRevert: () => void;
}) {
  const toolLabel = toolLabelOf(message);
  return (
    <div className={'ctx-item' + (expanded ? ' is-open' : '')}>
      <button type="button" className="ctx-item-head" onClick={onToggle} aria-expanded={expanded}>
        <span className="ctx-caret" aria-hidden>
          {expanded ? '▾' : '▸'}
        </span>
        <span className="ctx-index">#{message.index}</span>
        <span className={'ctx-tag is-' + message.role}>{ROLE_LABEL[message.role] ?? message.role}</span>
        <span className={'ctx-preview' + (!message.text && toolLabel ? ' is-tools' : '')}>
          {expanded ? '' : message.text ? preview(message.text) : toolLabel ? `调用 ${toolLabel}` : '（空）'}
        </span>
        <span className="ctx-len">{count(message.text.length)} 字</span>
        {changed && <span className="ctx-badge">已改</span>}
      </button>
      {expanded && (
        <div className="ctx-editor">
          {message.editable ? (
            <>
              <textarea
                className="ctx-textarea"
                value={value}
                spellCheck={false}
                onChange={(event) => onChange(event.target.value)}
              />
              <div className="ctx-actions">
                <span className="ctx-diff">
                  {count(message.text.length)} → {count(value.length)} 字
                </span>
                <button type="button" className="ctx-link" onClick={onRevert} disabled={!changed}>
                  还原
                </button>
              </div>
            </>
          ) : (
            <>
              <pre className="ctx-readonly">{message.text || '（无文本内容）'}</pre>
              <div className="ctx-actions">
                <span className="ctx-diff">
                  只读：{message.reason ?? '不可编辑'}
                  {toolLabel && <span className="ctx-tools"> · {toolLabel}</span>}
                </span>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

export function ContextPanel({
  context,
  loading,
  error,
  busy,
  streaming,
  onReload,
  onApply,
}: {
  context: ContextSnapshot | null;
  loading: boolean;
  error: string | null;
  busy: boolean;
  streaming: boolean;
  onReload: () => void;
  onApply: (edits: { sections: Record<string, string>; messages: Record<string, string> }) => void;
}) {
  const [tab, setTab] = useState<Tab>('system');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [sections, setSections] = useState<Record<string, string>>({});
  const [messages, setMessages] = useState<Record<string, string>>({});

  // 换会话或重新拉取后，草稿必须作废，否则会把上一份上下文的编辑带到新会话
  useEffect(() => {
    setSections({});
    setMessages({});
    setExpanded(null);
  }, [context?.sessionId, context?.leafId]);

  const sectionMap = useMemo(() => {
    const map = new Map<string, ContextSection>();
    for (const section of context?.system.sections ?? []) map.set(section.name, section);
    return map;
  }, [context]);

  const changedSections = useMemo(() => {
    const out: Record<string, string> = {};
    for (const [name, value] of Object.entries(sections)) {
      const original = sectionMap.get(name);
      if (original && value !== original.text) out[name] = value;
    }
    return out;
  }, [sections, sectionMap]);

  const changedMessages = useMemo(() => {
    const out: Record<string, string> = {};
    for (const [entryId, value] of Object.entries(messages)) {
      const original = context?.messages.find((item) => item.entryId === entryId);
      if (original && value !== original.text) out[entryId] = value;
    }
    return out;
  }, [messages, context]);

  // system 由「系统提示」分段承载，对话列表不再重复列出
  const dialogMessages = useMemo(
    () => (context?.messages ?? []).filter((message) => message.role !== 'system'),
    [context],
  );

  const changedCount = Object.keys(changedSections).length + Object.keys(changedMessages).length;

  const toggle = (key: string) => setExpanded((current) => (current === key ? null : key));

  if (loading && !context) {
    return <p className="panel-note">正在读取上下文…</p>;
  }

  if (error && !context) {
    return (
      <>
        <p className="panel-note">{error}</p>
        <button type="button" className="ctx-link" onClick={onReload}>
          重试
        </button>
      </>
    );
  }

  if (!context) {
    return <p className="panel-note">打开一个会话后可以编辑上下文</p>;
  }

  const sectionsList = context.system.sections;

  return (
    <div className="ctx-panel">
      <div className="ctx-toolbar">
        <div className="ctx-segmented" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'system'}
            className={'ctx-segment' + (tab === 'system' ? ' is-active' : '')}
            onClick={() => {
              setTab('system');
              setExpanded(null);
            }}
          >
            系统提示
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'messages'}
            className={'ctx-segment' + (tab === 'messages' ? ' is-active' : '')}
            onClick={() => {
              setTab('messages');
              setExpanded(null);
            }}
          >
            对话
          </button>
        </div>
        <span className="ctx-count">{changedCount > 0 ? `已改 ${changedCount} 处` : '未改动'}</span>
      </div>

      <div className="ctx-list">
        {tab === 'system' ? (
          sectionsList.length > 0 ? (
            sectionsList.map((section) => (
              <SectionRow
                key={section.name}
                section={section}
                value={sections[section.name] ?? section.text}
                changed={changedSections[section.name] !== undefined}
                expanded={expanded === `sys:${section.name}`}
                onToggle={() => toggle(`sys:${section.name}`)}
                onChange={(text) => setSections((value) => ({ ...value, [section.name]: text }))}
                onRevert={() =>
                  setSections((value) => {
                    const next = { ...value };
                    delete next[section.name];
                    return next;
                  })
                }
              />
            ))
          ) : (
            <p className="panel-note">
              当前会话使用整段系统提示（forced prompt），没有可编辑的命名段落。
            </p>
          )
        ) : dialogMessages.length > 0 ? (
          dialogMessages.map((message) => (
            <MessageRow
              key={message.entryId}
              message={message}
              value={messages[message.entryId] ?? message.text}
              changed={changedMessages[message.entryId] !== undefined}
              expanded={expanded === `msg:${message.entryId}`}
              onToggle={() => toggle(`msg:${message.entryId}`)}
              onChange={(text) => setMessages((value) => ({ ...value, [message.entryId]: text }))}
              onRevert={() =>
                setMessages((value) => {
                  const next = { ...value };
                  delete next[message.entryId];
                  return next;
                })
              }
            />
          ))
        ) : (
          <p className="panel-note">当前分支还没有消息。</p>
        )}
      </div>

      <div className="ctx-footer">
        <p className="panel-note">
          {streaming
            ? '会话正在生成，结束后才能应用'
            : `应用后生成副本并切换，原会话保持不变（共 ${count(dialogMessages.length)} 条消息）`}
        </p>
        <button
          type="button"
          className="ctx-apply"
          disabled={changedCount === 0 || busy || streaming}
          onClick={() => onApply({ sections: changedSections, messages: changedMessages })}
        >
          {busy ? '正在生成副本…' : '应用并切换'}
        </button>
      </div>
    </div>
  );
}
