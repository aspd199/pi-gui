// 用真实抓取的事件流驱动 reducer，断言消息树、工具回填与 ANSI 清理
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { applyEvent, hydrate, initialState } from '../ui/src/state/store.ts';
import { mapEvent } from '../bridge/pi-session.js';

const raw = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, 'm4-events.json'), 'utf8'));

let state = initialState;
let mapped = 0;
for (const event of raw) {
  const kind = mapEvent(event);
  if (!kind) continue;
  mapped += 1;
  state = applyEvent(state, kind);
}

const roles = state.messages.map((message) => message.role);
const assistant = state.messages.filter((message) => message.role === 'assistant');
const tools = state.messages.flatMap((message) => message.blocks.filter((block) => block.kind === 'tool'));
const thinking = state.messages.flatMap((message) =>
  message.blocks.filter((block) => block.kind === 'thinking').map((block) => block.text),
);

console.log('映射事件 =', mapped, '/', raw.length);
console.log('消息角色 =', roles.join(' → '));
console.log('助手消息 =', assistant.length, '工具块 =', tools.length);
console.log('工具输出 =', JSON.stringify(tools[0]?.output ?? null), '状态 =', tools[0]?.status);

assert.ok(mapped > 20, '映射事件过少，事件类型可能改了');
assert.equal(roles[0], 'user', '首条应为用户消息');
assert.ok(assistant.length >= 2, '助手消息数量不对');
assert.equal(state.streaming, false, 'settled 之后不应仍在流式状态');

assert.equal(tools.length, 1, '应当只有一个工具块');
assert.equal(tools[0].name, 'bash');
assert.equal(tools[0].status, 'done', '工具结果没有回填到工具块');
assert.equal(tools[0].output.trim(), '42', '工具输出不对');
assert.ok(!thinking.some((text) => text.includes('\u001b')), 'thinking 里仍残留 ANSI 转义');

const restored = hydrate(raw.filter((event) => event.type === 'message_end').map((event) => event.message));
assert.equal(restored.length, 5, '回放消息数量不对: ' + restored.length);
assert.ok(
  restored.some((message) => message.blocks.some((block) => block.kind === 'tool' && block.status === 'done')),
  '回放时工具结果没有回到工具块',
);

console.log('reducer 校验通过');
