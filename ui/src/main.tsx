import { createRoot } from 'react-dom/client';
import 'highlight.js/styles/github.css';
import './styles.css';
import App from './App.tsx';

const root = document.getElementById('root');
if (!root) throw new Error('缺少 #root 挂载点');

// 关闭 WebView 默认右键菜单；目录树节点有自定义菜单，输入框与选中的文本保留原生菜单
const EDITABLE_SELECTOR = 'input, textarea, select, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]';

function hasTextSelection(): boolean {
  const selection = window.getSelection();
  return Boolean(selection && !selection.isCollapsed && selection.toString().trim().length > 0);
}

document.addEventListener('contextmenu', (event) => {
  const target = event.target;
  if (target instanceof Element && target.closest(EDITABLE_SELECTOR)) return;
  if (hasTextSelection()) return;
  event.preventDefault();
});

createRoot(root).render(<App />);
