import { useEffect, useRef, useState } from 'react';
import hljs from 'highlight.js/lib/common';
import { renderMarkdown } from '../lib/markdown.ts';

// 流式期间每 120ms 合并一次重解析；每个 delta 都全量 parse + sanitize 是 O(n²)
const STREAM_INTERVAL = 120;

export function Markdown({ text, streaming = false }: { text: string; streaming?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [html, setHtml] = useState(() => renderMarkdown(text));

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

  return <div ref={ref} className="markdown" dangerouslySetInnerHTML={{ __html: html }} />;
}
