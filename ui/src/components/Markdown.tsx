import { useContext, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { createPortal } from 'react-dom';
import hljs from 'highlight.js/lib/common';
import { renderMarkdown } from '../lib/markdown.ts';
import type { FileRefInfo } from '../lib/ipc.ts';
import { FileRefContext, FileRefMenu, LinkMenu } from './FileRefMenu.tsx';

// 流式期间每 120ms 合并一次重解析；每个 delta 都全量 parse + sanitize 是 O(n²)
const STREAM_INTERVAL = 120;
const TIP_WIDTH = 360;

interface HoverTip {
  info: FileRefInfo;
  imageUrl: string | null;
  left: number;
  top: number;
}

interface MenuState {
  root: string;
  info: FileRefInfo;
  x: number;
  y: number;
}

interface LinkMenuState {
  url: string;
  x: number;
  y: number;
}

function inlineCodeOf(target: EventTarget | null, root: HTMLElement | null): HTMLElement | null {
  if (!(target instanceof Element) || !root) return null;
  const code = target.closest('code');
  if (!(code instanceof HTMLElement) || !root.contains(code)) return null;
  if (code.closest('pre')) return null;
  return code;
}

function anchorOf(target: EventTarget | null, root: HTMLElement | null): HTMLAnchorElement | null {
  if (!(target instanceof Element) || !root) return null;
  const anchor = target.closest('a');
  if (!(anchor instanceof HTMLAnchorElement) || !root.contains(anchor)) return null;
  return anchor;
}

function linkUrlOf(anchor: HTMLAnchorElement): string | null {
  const href = (anchor.getAttribute('href') ?? '').trim();
  return /^(?:https?:\/\/|mailto:)/i.test(href) ? href : null;
}

function codeUrlOf(code: HTMLElement | null): string | null {
  if (!code) return null;
  const text = (code.textContent ?? '').trim();
  return /^(?:https?:\/\/|mailto:)\S+$/i.test(text) ? text : null;
}

export function Markdown({ text, streaming = false }: { text: string; streaming?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [html, setHtml] = useState(() => renderMarkdown(text));
  const actions = useContext(FileRefContext);
  const [tip, setTip] = useState<HoverTip | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [linkMenu, setLinkMenu] = useState<LinkMenuState | null>(null);
  const hoverCode = useRef<HTMLElement | null>(null);
  const hoverSeq = useRef(0);
  const menuSeq = useRef(0);
  const scanSeq = useRef(0);

  useEffect(() => {
    if (!streaming) {
      setHtml(renderMarkdown(text));
      return;
    }
    const timer = window.setTimeout(() => setHtml(renderMarkdown(text)), STREAM_INTERVAL);
    return () => window.clearTimeout(timer);
  }, [text, streaming]);

  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    root.querySelectorAll<HTMLElement>('pre code').forEach((node) => {
      if (node.dataset.highlighted === '1') return;
      try {
        hljs.highlightElement(node);
        node.dataset.highlighted = '1';
      } catch {
        // 语言不支持时保持纯文本，不影响渲染
      }
    });
  }, [html]);

  useEffect(() => {
    hoverSeq.current += 1;
    hoverCode.current = null;
    setTip(null);
    setMenu(null);
    setLinkMenu(null);
  }, [html]);

  // 输出完成后再统一探测行内代码是否为真实路径，有效项提前打标，和普通代码区分开
  useEffect(() => {
    const root = ref.current;
    const cwd = actions?.cwd;
    if (!root || !cwd || streaming) return;
    const seq = ++scanSeq.current;
    const codes = Array.from(root.querySelectorAll<HTMLElement>('code')).filter((code) => {
      if (code.closest('pre')) return false;
      const value = code.textContent ?? '';
      return value.trim().length > 0 && value.length <= 512 && !/[\r\n]/.test(value);
    });
    if (codes.length === 0) return;
    const inspect = actions.inspect;
    let cancelled = false;
    void (async () => {
      for (const code of codes) {
        if (cancelled || seq !== scanSeq.current) return;
        if (codeUrlOf(code)) {
          code.dataset.urlRef = '1';
          continue;
        }
        const info = await inspect(cwd, code.textContent ?? '');
        if (cancelled || seq !== scanSeq.current) return;
        if (info) code.dataset.fileRef = '1';
        else code.removeAttribute('data-file-ref');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [html, streaming, actions]);

  useEffect(() => {
    if (!actions?.cwd) {
      setTip(null);
      setMenu(null);
      hoverCode.current = null;
    }
  }, [actions?.cwd]);

  const clearHover = () => {
    hoverSeq.current += 1;
    hoverCode.current = null;
    setTip(null);
  };

  useEffect(() => {
    if (!tip) return;
    const onScroll = () => clearHover();
    window.addEventListener('scroll', onScroll, true);
    return () => window.removeEventListener('scroll', onScroll, true);
  }, [tip]);

  const showTip = async (code: HTMLElement) => {
    if (codeUrlOf(code)) {
      code.dataset.urlRef = '1';
      return;
    }
    if (!actions?.cwd) return;
    const root = actions.cwd;
    const seq = ++hoverSeq.current;
    hoverCode.current = code;
    setTip(null);
    const info = await actions.inspect(root, code.textContent ?? '');
    if (seq !== hoverSeq.current || hoverCode.current !== code) return;
    if (!info) {
      code.removeAttribute('data-file-ref');
      return;
    }
    code.dataset.fileRef = '1';
    const rect = code.getBoundingClientRect();
    const estimatedHeight = info.image ? 190 : 40;
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - TIP_WIDTH - 12));
    let top = rect.bottom + 6;
    if (top + estimatedHeight > window.innerHeight - 8) {
      top = Math.max(8, rect.top - estimatedHeight - 6);
    }
    setTip({ info, imageUrl: null, left, top });
    if (!info.image) return;
    const imageUrl = await actions.readImage(root, info.path);
    if (seq !== hoverSeq.current || hoverCode.current !== code) return;
    if (imageUrl) {
      setTip((current) =>
        current && current.info.path === info.path ? { ...current, imageUrl } : current,
      );
    }
  };

  const handleMouseOver = (event: ReactMouseEvent<HTMLDivElement>) => {
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed) return;
    const code = inlineCodeOf(event.target, ref.current);
    if (!code || hoverCode.current === code) return;
    void showTip(code);
  };

  const handleMouseOut = (event: ReactMouseEvent<HTMLDivElement>) => {
    const code = inlineCodeOf(event.target, ref.current);
    if (!code || hoverCode.current !== code) return;
    const related = event.relatedTarget as Node | null;
    if (related && code.contains(related)) return;
    clearHover();
  };

  const handleContextMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed) return;
    const anchor = anchorOf(event.target, ref.current);
    const url = anchor ? linkUrlOf(anchor) : null;
    if (url) {
      event.preventDefault();
      event.stopPropagation();
      clearHover();
      setMenu(null);
      setLinkMenu({ url, x: event.clientX, y: event.clientY });
      return;
    }
    if (!actions?.cwd) return;
    const code = inlineCodeOf(event.target, ref.current);
    const codeUrl = codeUrlOf(code);
    if (codeUrl) {
      event.preventDefault();
      event.stopPropagation();
      clearHover();
      setMenu(null);
      setLinkMenu({ url: codeUrl, x: event.clientX, y: event.clientY });
      return;
    }
    if (!code) return;
    event.preventDefault();
    event.stopPropagation();
    clearHover();
    const root = actions.cwd;
    const x = event.clientX;
    const y = event.clientY;
    const seq = ++menuSeq.current;
    void actions.inspect(root, code.textContent ?? '').then((info) => {
      if (seq !== menuSeq.current) return;
      if (!info) {
        code.removeAttribute('data-file-ref');
        return;
      }
      code.dataset.fileRef = '1';
      setLinkMenu(null);
      setMenu({ root, info, x, y });
    });
  };

  const handleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (anchorOf(event.target, ref.current)) event.preventDefault();
  };

  const handleDoubleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    const anchor = anchorOf(event.target, ref.current);
    const url = anchor
      ? linkUrlOf(anchor)
      : codeUrlOf(inlineCodeOf(event.target, ref.current));
    if (!url || !actions) return;
    event.preventDefault();
    setLinkMenu(null);
    void actions.onOpenUrl(url);
  };

  return (
    <>
      <div
        ref={ref}
        className="markdown"
        onMouseOver={handleMouseOver}
        onMouseOut={handleMouseOut}
        onMouseLeave={clearHover}
        onClick={handleClick}
        onDoubleClick={handleDoubleClick}
        onContextMenu={handleContextMenu}
        dangerouslySetInnerHTML={{ __html: html }}
      />
      {tip &&
        createPortal(
          <div className="file-ref-tip" role="tooltip" style={{ left: tip.left, top: tip.top }}>
            {tip.info.image && tip.imageUrl && (
              <img className="file-ref-tip-image" src={tip.imageUrl} alt={tip.info.name} />
            )}
            <div className="file-ref-tip-path">{tip.info.path}</div>
          </div>,
          document.body,
        )}
      {linkMenu && actions && (
        <LinkMenu
          key={`${linkMenu.url}:${linkMenu.x}:${linkMenu.y}`}
          url={linkMenu.url}
          x={linkMenu.x}
          y={linkMenu.y}
          onOpen={actions.onOpenUrl}
          onNotice={actions.onNotice}
          onClose={() => setLinkMenu(null)}
        />
      )}
      {menu && actions && (
        <FileRefMenu
          key={`${menu.info.path}:${menu.x}:${menu.y}`}
          root={menu.root}
          file={menu.info}
          x={menu.x}
          y={menu.y}
          actions={actions}
          onClose={() => setMenu(null)}
        />
      )}
    </>
  );
}
