import { createRoot } from 'react-dom/client';
import 'highlight.js/styles/github.css';
import './styles.css';
import App from './App.tsx';

const root = document.getElementById('root');
if (!root) throw new Error('缺少 #root 挂载点');

createRoot(root).render(<App />);
