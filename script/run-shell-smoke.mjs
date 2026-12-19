// 无窗口冒烟：启动壳层 → Rust 驱动桥接 → open/prompt/settled/state/close + 会话索引 → 断言 JSON
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const bin = path.join(root, 'src-tauri', 'target', 'debug', process.platform === 'win32' ? 'pi-gui.exe' : 'pi-gui');
const workDir = path.join(os.tmpdir(), '_pi-gui');
const out = path.join(workDir, 'm4-smoke.json');
const sessionDir = path.join(workDir, 'sessions');

if (!fs.existsSync(bin)) {
  console.error('找不到壳层产物: ' + bin + '\n先执行 pnpm build:web && cargo build --manifest-path src-tauri/Cargo.toml');
  process.exit(2);
}

fs.mkdirSync(workDir, { recursive: true });
fs.rmSync(out, { force: true });
fs.rmSync(sessionDir, { recursive: true, force: true });
fs.mkdirSync(sessionDir, { recursive: true });

const started = Date.now();
const run = spawnSync(bin, [], {
  env: {
    ...process.env,
    PI_GUI_SMOKE_OUT: out,
    // 冒烟写自己的会话目录，不碰用户的 ~/.pi；写入与索引都走这一条路径
    PI_GUI_SMOKE_SESSIONS: sessionDir,
  },
  stdio: 'inherit',
  timeout: 300000,
});

if (!fs.existsSync(out)) {
  console.error('冒烟未产出报告，退出码=' + run.status + ' 信号=' + run.signal);
  process.exit(1);
}

const report = JSON.parse(fs.readFileSync(out, 'utf8'));
const steps = new Map(report.steps.map((s) => [s.step, s]));
const text = steps.get('text')?.text ?? '';
const env = steps.get('env')?.env ?? {};
const sessionId = steps.get('open')?.response?.result?.sessionId ?? null;
const listed = steps.get('sessions_after')?.response?.result?.sessions ?? [];

console.log('');
console.log('node    : ' + (env.nodeVersion ?? '缺失'));
console.log('pi      : ' + (env.pi ?? '缺失'));
console.log('script  : ' + (env.scriptOk ? 'ok' : '缺失'));
console.log('session : ' + (sessionId ?? '-'));
console.log('reply   : ' + JSON.stringify(text));
console.log('索引    : ' + listed.length + ' 条' + (listed[0] ? ' · ' + JSON.stringify(listed[0].preview) : ''));
console.log('耗时    : ' + ((Date.now() - started) / 1000).toFixed(1) + 's');

const fail = (message) => {
  console.error('失败: ' + message);
  process.exit(1);
};

if (!report.ok) fail(report.error);
if (text.trim() !== 'M4') fail('回复不符合预期: ' + JSON.stringify(text));
if (!sessionId) fail('没有拿到 sessionId');
if (!listed.some((item) => item.id === sessionId)) fail('新会话没有出现在索引里: ' + JSON.stringify(listed.map((i) => i.id)));
if (listed.some((item) => 'allMessagesText' in item)) fail('索引里泄漏了 allMessagesText 全量正文');

console.log('冒烟通过');
