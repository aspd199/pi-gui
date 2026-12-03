import { useEffect, useRef, useState } from 'react';
import type { UiRequest } from '../state/store.ts';
import { useFocusTrap } from '../lib/use-focus-trap.ts';

export type UiResponse = { value: string } | { confirmed: boolean } | { cancelled: true };

// 扩展在 pi 侧调用 ctx.ui.select/confirm/input/editor 时会停下来等这一帧回应
export function ExtUi({
  request,
  onRespond,
}: {
  request: UiRequest;
  onRespond: (id: string, response: UiResponse) => void;
}) {
  const [text, setText] = useState(request.prefill ?? '');
  const inputRef = useRef<HTMLInputElement>(null);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const cardRef = useFocusTrap<HTMLDivElement>();

  useEffect(() => {
    setText(request.prefill ?? '');
  }, [request.id, request.prefill]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onRespond(request.id, { cancelled: true });
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onRespond, request.id]);

  useEffect(() => {
    const node = request.method === 'input' ? inputRef.current : editorRef.current;
    if (!node) return;
    node.focus();
    if (node instanceof HTMLInputElement) node.select();
  }, [request.id, request.method]);

  const cancel = () => onRespond(request.id, { cancelled: true });

  return (
    <div className="extui-backdrop" onClick={cancel}>
      <div
        className="extui-card"
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-label={request.title || '扩展请求'}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="extui-head">
          <span className="extui-badge">扩展</span>
          {request.title && <h3 className="extui-title">{request.title}</h3>}
        </div>

        {request.message && request.method !== 'notice' && <p className="extui-message">{request.message}</p>}

        {request.method === 'notice' && (
          <>
            <pre className="extui-pre">{request.message}</pre>
            <div className="extui-actions">
              <button type="button" className="btn btn-primary" autoFocus onClick={cancel}>
                关闭
              </button>
            </div>
          </>
        )}

        {request.method === 'select' && (
          <div className="extui-options" role="listbox">
            {(request.options ?? []).map((option, index) => (
              <button
                type="button"
                role="option"
                aria-selected={false}
                key={option + index}
                className="extui-option"
                autoFocus={index === 0}
                onClick={() => onRespond(request.id, { value: option })}
              >
                {option}
              </button>
            ))}
            {(request.options ?? []).length === 0 && <p className="extui-empty">没有可选项</p>}
          </div>
        )}

        {request.method === 'confirm' && (
          <div className="extui-actions">
            <button type="button" className="btn" onClick={() => onRespond(request.id, { confirmed: false })}>
              取消
            </button>
            <button
              type="button"
              className="btn btn-primary"
              autoFocus
              onClick={() => onRespond(request.id, { confirmed: true })}
            >
              确认
            </button>
          </div>
        )}

        {request.method === 'input' && (
          <>
            <input
              className="extui-field"
              ref={inputRef}
              value={text}
              placeholder={request.placeholder}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  onRespond(request.id, { value: text });
                }
              }}
            />
            <div className="extui-actions">
              <button type="button" className="btn" onClick={cancel}>
                取消
              </button>
              <button type="button" className="btn btn-primary" onClick={() => onRespond(request.id, { value: text })}>
                确定
              </button>
            </div>
          </>
        )}

        {request.method === 'editor' && (
          <>
            <textarea
              className="extui-field extui-textarea"
              ref={editorRef}
              value={text}
              rows={8}
              placeholder={request.placeholder}
              onChange={(event) => setText(event.target.value)}
            />
            <div className="extui-actions">
              <button type="button" className="btn" onClick={cancel}>
                取消
              </button>
              <button type="button" className="btn btn-primary" onClick={() => onRespond(request.id, { value: text })}>
                确定
              </button>
            </div>
          </>
        )}

        <p className="extui-hint">
          {request.method === 'notice' ? 'Esc 关闭 · 由当前会话的扩展发起' : 'Esc 取消 · 由当前会话的扩展发起'}
        </p>
      </div>
    </div>
  );
}
