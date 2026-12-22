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
  bashExecution: 'bash',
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
      <div className="ctx-item-head">
        <button type="button" className="ctx-item-toggle" onClick={onToggle} aria-expanded={expanded}>
          <span className="ctx-caret" aria-hidden>
            {expanded ? '▾' : '▸'}
          </span>
          <span className="ctx-tag is-system">{section.name}</span>
          <span className="ctx-preview">{expanded ? '' : preview(section.text)}</span>
          <span className="ctx-len">{count(value.length)} 字</span>
          {changed && <span className="ctx-badge">已改</span>}
        </button>
      </div>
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

interface DialogGroup {
  id: string;
  messages: ContextMessage[];
}

function MessageBlocks({
  message,
  drafts,
  onDraft,
  onRevert,
}: {
  message: ContextMessage;
  drafts: Record<string, string>;
  onDraft: (blockIndex: number, text: string) => void;
  onRevert: (blockIndex: number) => void;
}) {
  if (message.blocks.length === 0) return <p className="panel-note">（没有内容块）</p>;
  return (
    <>
      {message.blocks.map((block) => {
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
      })}
    </>
  );
}

function DialogGroupRow({
  group,
  drafts,
  changedMessages,
  removed,
  removable,
  expanded,
  onToggle,
  onDraft,
  onRevert,
  onRemove,
}: {
  group: DialogGroup;
  drafts: Record<string, string>;
  changedMessages: Record<string, ContextMessageEdit>;
  removed: Record<string, true>;
  removable: boolean;
  expanded: boolean;
  onToggle: () => void;
  onDraft: (entryId: string, blockIndex: number, text: string) => void;
  onRevert: (entryId: string, blockIndex: number) => void;
  onRemove: () => void;
}) {
  const messages = group.messages;
  const multi = messages.length > 1;
  const first = messages[0];
  const last = messages[messages.length - 1];
  const removedGroup = messages.every((message) => Boolean(removed[message.entryId]));
  const anyCompacted = messages.some((message) => message.compacted);
  const anyChanged = messages.some((message) => Boolean(changedMessages[message.entryId]?.blocks));
  const firstToolLabel = toolLabelOf(first);
  const toolNames = [...new Set(messages.flatMap((message) => message.tools ?? []))];
  const assistantCount = messages.filter((message) => message.role === 'assistant').length;
  const resultCount = messages.filter((message) => message.role === 'toolResult').length;
  const totalLength = messages.reduce((sum, message) => sum + message.text.length, 0);
  const indexLabel = multi ? `#${first.index}–${last.index}` : `#${first.index}`;
  const pickTitle = !removable
    ? '组内含已压缩消息，不可删除'
    : multi
      ? `整组删除这 ${messages.length} 条消息（${assistantCount} 条助手消息 + ${resultCount} 条工具结果）`
      : '删除此消息';
  return (
    <div
      className={
        'ctx-item' +
        (expanded ? ' is-open' : '') +
        (anyCompacted ? ' is-compacted' : '') +
        (removedGroup ? ' is-removed' : '')
      }
    >
      <div className="ctx-item-head">
        <input
          type="checkbox"
          className="ctx-pick"
          checked={removedGroup}
          disabled={!removable}
          aria-label={multi ? `删除消息 ${indexLabel} 整组` : `删除消息 ${indexLabel}`}
          title={pickTitle}
          onChange={onRemove}
        />
        <button type="button" className="ctx-item-toggle" onClick={onToggle} aria-expanded={expanded}>
          <span className="ctx-caret" aria-hidden>
            {expanded ? '▾' : '▸'}
          </span>
          <span className="ctx-index">{indexLabel}</span>
          {multi ? (
            <>
              <span className="ctx-tag is-group">工具组 ×{messages.length}</span>
              <span className={'ctx-preview' + (toolNames.length > 0 ? ' is-tools' : '')}>
                {expanded
                  ? ''
                  : toolNames.length > 0
                    ? `调用 ${toolNames.join('、')}（${resultCount} 条结果）`
                    : preview(messages.map((message) => message.text).find(Boolean) ?? '')}
              </span>
              <span className="ctx-len">{count(totalLength)} 字</span>
            </>
          ) : (
            <>
              <span className={'ctx-tag is-' + first.role}>{ROLE_LABEL[first.role] ?? first.role}</span>
              <span className={'ctx-preview' + (!first.text && firstToolLabel ? ' is-tools' : '')}>
                {expanded
                  ? ''
                  : first.text
                    ? preview(first.text)
                    : firstToolLabel
                      ? `调用 ${firstToolLabel}`
                      : '（空）'}
              </span>
              <span className="ctx-len">{count(first.text.length)} 字</span>
            </>
          )}
          {anyCompacted && <span className="ctx-badge is-stale">已压缩</span>}
          {removedGroup && <span className="ctx-badge is-remove">将删除</span>}
          {anyChanged && <span className="ctx-badge">已改</span>}
        </button>
      </div>
      {expanded && (
        <div className="ctx-editor">
          {multi && (
            <span className="ctx-remove-note">
              {removedGroup
                ? `这 ${messages.length} 条消息同属一组，已整组标记删除；取消勾选即可恢复编辑`
                : `这 ${messages.length} 条消息同属一组（工具调用与其结果），删除时整组移除`}
            </span>
          )}
          {removedGroup ? (
            multi ? null : <p className="panel-note">已标记删除，取消左侧勾选即可恢复编辑。</p>
          ) : multi ? (
            messages.map((message) => {
              const memberToolLabel = toolLabelOf(message);
              const memberChanged = Boolean(changedMessages[message.entryId]?.blocks);
              return (
                <div className="ctx-member" key={message.entryId}>
                  <div className="ctx-member-head">
                    <span className="ctx-index">#{message.index}</span>
                    <span className={'ctx-tag is-' + message.role}>
                      {ROLE_LABEL[message.role] ?? message.role}
                    </span>
                    <span
                      className={'ctx-preview' + (!message.text && memberToolLabel ? ' is-tools' : '')}
                    >
                      {message.text
                        ? preview(message.text)
                        : memberToolLabel
                          ? `调用 ${memberToolLabel}`
                          : '（空）'}
                    </span>
                    <span className="ctx-len">{count(message.text.length)} 字</span>
                    {message.compacted && <span className="ctx-badge is-stale">已压缩</span>}
                    {memberChanged && <span className="ctx-badge">已改</span>}
                  </div>
                  <MessageBlocks
                    message={message}
                    drafts={drafts}
                    onDraft={(blockIndex, text) => onDraft(message.entryId, blockIndex, text)}
                    onRevert={(blockIndex) => onRevert(message.entryId, blockIndex)}
                  />
                </div>
              );
            })
          ) : (
            <MessageBlocks
              message={first}
              drafts={drafts}
              onDraft={(blockIndex, text) => onDraft(first.entryId, blockIndex, text)}
              onRevert={(blockIndex) => onRevert(first.entryId, blockIndex)}
            />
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
  const [removed, setRemoved] = useState<Record<string, true>>({});
  const [prune, setPrune] = useState(false);

  // 换会话或重新拉取后，草稿必须作废，否则会把上一份上下文的编辑带到新会话
  useEffect(() => {
    setSections({});
    setDrafts({});
    setRemoved({});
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

  // system 由「系统提示」分段承载，对话列表不再重复列出
  const dialogMessages = useMemo(
    () => (context?.messages ?? []).filter((message) => message.role !== 'system'),
    [context],
  );

  const changedMessages = useMemo(() => {
    const out: Record<string, ContextMessageEdit> = {};
    for (const message of dialogMessages) {
      if (removed[message.entryId] && !message.compacted) {
        out[message.entryId] = { remove: true };
      }
    }
    for (const [key, value] of Object.entries(drafts)) {
      const sep = key.lastIndexOf(':');
      if (sep < 0) continue;
      const entryId = key.slice(0, sep);
      const index = key.slice(sep + 1);
      if (removed[entryId]) continue;
      const message = dialogMessages.find((item) => item.entryId === entryId);
      const block = message?.blocks.find((item) => String(item.index) === index);
      if (!message || !block || !block.editable || message.compacted || value === block.text) continue;
      const blocks = { ...(out[entryId]?.blocks ?? {}), [index]: value };
      out[entryId] = { ...out[entryId], blocks };
    }
    return out;
  }, [drafts, removed, dialogMessages]);

  const removedCount = useMemo(
    () => Object.values(changedMessages).filter((item) => item.remove).length,
    [changedMessages],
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

  const changedCount = Object.keys(changedSections).length + changedBlockCount + removedCount;

  const toggle = (key: string) => setExpanded((current) => (current === key ? null : key));

  // 工具调用与对应 toolResult 是同一删除单元：列表按组显示，组内必须同进同退
  const groupOf = (message: ContextMessage) => message.groupEntryIds ?? [message.entryId];

  const dialogGroups = useMemo(() => {
    const out: DialogGroup[] = [];
    const owner = new Map<string, DialogGroup>();
    for (const message of dialogMessages) {
      const ids = message.groupEntryIds ?? [message.entryId];
      const existing = ids
        .map((id) => owner.get(id))
        .find((group): group is DialogGroup => Boolean(group));
      const group = existing ?? { id: message.entryId, messages: [] };
      if (!existing) out.push(group);
      group.messages.push(message);
      owner.set(message.entryId, group);
      for (const id of ids) owner.set(id, group);
    }
    return out;
  }, [dialogMessages]);

  const groupRemovable = (group: DialogGroup) => group.messages.every((message) => !message.compacted);

  const removableGroups = dialogGroups.filter(groupRemovable);
  const removableMessages = removableGroups.flatMap((group) => group.messages);
  const allRemovableSelected =
    removableMessages.length > 0 && removableMessages.every((message) => removed[message.entryId]);
  const someRemovableSelected = removableMessages.some((message) => removed[message.entryId]);

  const setRemoval = (messages: ContextMessage[], on: boolean) => {
    const ids = new Set<string>();
    for (const message of messages) for (const id of groupOf(message)) ids.add(id);
    setRemoved((current) => {
      const next = { ...current };
      for (const id of ids) {
        if (on) next[id] = true;
        else delete next[id];
      }
      return next;
    });
    if (!on) return;
    setDrafts((current) => {
      const next = { ...current };
      for (const key of Object.keys(next)) {
        const sep = key.lastIndexOf(':');
        if (sep > 0 && ids.has(key.slice(0, sep))) delete next[key];
      }
      return next;
    });
  };

  const toggleRemoval = (group: DialogGroup) => {
    const allRemoved = group.messages.every((message) => Boolean(removed[message.entryId]));
    setRemoval(group.messages, !allRemoved);
  };

  const toggleAllRemoval = () => setRemoval(removableMessages, !allRemovableSelected);
  const clearSelection = () => setRemoval(removableMessages, false);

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

      {tab === 'messages' && dialogMessages.length > 0 && (
        <div className="ctx-pickbar">
          <label className="ctx-check">
            <input
              type="checkbox"
              className="ctx-pick"
              checked={allRemovableSelected}
              ref={(el) => {
                if (el) el.indeterminate = someRemovableSelected && !allRemovableSelected;
              }}
              disabled={removableMessages.length === 0}
              onChange={toggleAllRemoval}
            />
            全选可删除消息
          </label>
          {removedCount > 0 && (
            <>
              <span className="ctx-count">已选 {count(removedCount)} 条</span>
              <button type="button" className="ctx-link" onClick={clearSelection}>
                清除选择
              </button>
            </>
          )}
        </div>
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
        ) : dialogGroups.length > 0 ? (
          dialogGroups.map((group) => (
            <DialogGroupRow
              key={group.id}
              group={group}
              drafts={drafts}
              changedMessages={changedMessages}
              removed={removed}
              removable={groupRemovable(group)}
              expanded={expanded === `grp:${group.id}`}
              onToggle={() => toggle(`grp:${group.id}`)}
              onDraft={(entryId, blockIndex, text) =>
                setDrafts((value) => ({ ...value, [draftKey(entryId, blockIndex)]: text }))
              }
              onRevert={(entryId, blockIndex) =>
                setDrafts((value) => {
                  const next = { ...value };
                  delete next[draftKey(entryId, blockIndex)];
                  return next;
                })
              }
              onRemove={() => toggleRemoval(group)}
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
            : `应用后生成副本并切换，原会话保持不变（共 ${count(dialogMessages.length)} 条消息${
                removedCount > 0 ? `，将移除 ${count(removedCount)} 条` : ''
              }）`}
        </p>
        {compactedCount > 0 && (
          <label
            className="ctx-check ctx-prune"
            title="这些消息的原文已被压缩摘要替代，pi 不再把它们发给模型；勾选后生成的副本里不再保留它们的原文记录，原会话保持不变。"
          >
            <input
              type="checkbox"
              checked={prune}
              onChange={(event) => setPrune(event.target.checked)}
            />
            <span>
              同时从副本中剔除 {count(compactedCount)} 条已压缩的旧消息
              <span className="ctx-check-note">
                {prune
                  ? '只去掉这些旧消息的原文，压缩摘要与其余消息保留'
                  : '不勾选则原文仍留在副本文件里，但不会发给模型'}
              </span>
            </span>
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
          {busy ? '正在生成副本…' : changedCount === 0 && prune ? '剔除并切换' : '应用并切换'}
        </button>
      </div>
    </div>
  );
}
