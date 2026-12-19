import { useEffect, useMemo, useState } from 'react';
import type {
  ContextEdits,
  ContextMessage,
  ContextMessageEdit,
  ContextSection,
  ContextSnapshot,
} from '../../lib/ipc.ts';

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

function draftKey(entryId: string, blockIndex: number): string {
  return `${entryId}:${blockIndex}`;
}

function MessageRow({
  message,
  drafts,
  changed,
  expanded,
  onToggle,
  onDraft,
  onRevert,
}: {
  message: ContextMessage;
  drafts: Record<string, string>;
  changed: boolean;
  expanded: boolean;
  onToggle: () => void;
  onDraft: (blockIndex: number, text: string) => void;
  onRevert: (blockIndex: number) => void;
}) {
  const toolLabel = toolLabelOf(message);
  return (
    <div
      className={
        'ctx-item' + (expanded ? ' is-open' : '') + (message.compacted ? ' is-compacted' : '')
      }
    >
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
        {message.compacted && <span className="ctx-badge is-stale">已压缩</span>}
        {changed && <span className="ctx-badge">已改</span>}
      </button>
      {expanded && (
        <div className="ctx-editor">
          {message.blocks.length === 0 ? (
            <p className="panel-note">（没有内容块）</p>
          ) : (
            message.blocks.map((block) => {
              const value = drafts[draftKey(message.entryId, block.index)] ?? block.text;
              const blockChanged = block.editable && value !== block.text;
              return (
                <div className="ctx-block" key={block.index}>
                  <div className="ctx-block-head">
                    <span className="ctx-block-index">#{block.index}</span>
                    <span className="ctx-tag">{block.type}</span>
                    {!block.editable && (
                      <span className="ctx-block-note">只读 · {block.reason ?? '不可编辑'}</span>
                    )}
                  </div>
                  {block.editable ? (
                    <>
                      <textarea
                        className="ctx-textarea"
                        value={value}
                        spellCheck={false}
                        onChange={(event) => onDraft(block.index, event.target.value)}
                      />
                      <div className="ctx-actions">
                        <span className="ctx-diff">
                          {count(block.text.length)} → {count(value.length)} 字
                        </span>
                        <button
                          type="button"
                          className="ctx-link"
                          onClick={() => onRevert(block.index)}
                          disabled={!blockChanged}
                        >
                          还原
                        </button>
                      </div>
                    </>
                  ) : (
                    <pre className="ctx-readonly">{block.text || '（无可显示内容）'}</pre>
                  )}
                </div>
              );
            })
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
  onApply: (edits: ContextEdits) => void;
}) {
  const [tab, setTab] = useState<Tab>('system');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [sections, setSections] = useState<Record<string, string>>({});
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [prune, setPrune] = useState(false);

  // 换会话或重新拉取后，草稿必须作废，否则会把上一份上下文的编辑带到新会话
  useEffect(() => {
    setSections({});
    setDrafts({});
    setExpanded(null);
    setPrune(false);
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
    const out: Record<string, ContextMessageEdit> = {};
    for (const [key, value] of Object.entries(drafts)) {
      const sep = key.lastIndexOf(':');
      if (sep < 0) continue;
      const entryId = key.slice(0, sep);
      const index = key.slice(sep + 1);
      const message = context?.messages.find((item) => item.entryId === entryId);
      const block = message?.blocks.find((item) => String(item.index) === index);
      if (!message || !block || !block.editable || message.compacted || value === block.text) continue;
      const blocks = { ...(out[entryId]?.blocks ?? {}), [index]: value };
      out[entryId] = { ...out[entryId], blocks };
    }
    return out;
  }, [drafts, context]);

  // system 由「系统提示」分段承载，对话列表不再重复列出
  const dialogMessages = useMemo(
    () => (context?.messages ?? []).filter((message) => message.role !== 'system'),
    [context],
  );

  const compactedCount = useMemo(
    () => dialogMessages.filter((message) => message.compacted).length,
    [dialogMessages],
  );

  const changedBlockCount = useMemo(
    () =>
      Object.values(changedMessages).reduce(
        (sum, item) => sum + Object.keys(item.blocks ?? {}).length,
        0,
      ),
    [changedMessages],
  );

  const changedCount = Object.keys(changedSections).length + changedBlockCount;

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

      {compactedCount > 0 && (
        <p className="ctx-notice">
          上下文已压缩：更早的 {count(compactedCount)} 条消息已被摘要替代，不再参与模型上下文，也无法编辑。
        </p>
      )}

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
              drafts={drafts}
              changed={changedMessages[message.entryId] !== undefined}
              expanded={expanded === `msg:${message.entryId}`}
              onToggle={() => toggle(`msg:${message.entryId}`)}
              onDraft={(blockIndex, text) =>
                setDrafts((value) => ({ ...value, [draftKey(message.entryId, blockIndex)]: text }))
              }
              onRevert={(blockIndex) =>
                setDrafts((value) => {
                  const next = { ...value };
                  delete next[draftKey(message.entryId, blockIndex)];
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
        {compactedCount > 0 && (
          <label className="ctx-check">
            <input
              type="checkbox"
              checked={prune}
              onChange={(event) => setPrune(event.target.checked)}
            />
            应用时清理 {count(compactedCount)} 条已压缩条目（仅写入副本）
          </label>
        )}
        <button
          type="button"
          className="ctx-apply"
          disabled={(changedCount === 0 && !prune) || busy || streaming}
          onClick={() =>
            onApply({ sections: changedSections, messages: changedMessages, ...(prune ? { prune: true } : {}) })
          }
        >
          {busy ? '正在生成副本…' : prune && changedCount === 0 ? '清理并切换' : '应用并切换'}
        </button>
      </div>
    </div>
  );
}
