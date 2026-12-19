#!/usr/bin/env node
/**
 * Offline demo: feeds a synthetic session snapshot through the real engine and
 * prints the receipt. Nothing is fetched, written or installed by this script.
 *
 *   node scripts/demo.mjs        # Chinese receipt
 *   node scripts/demo.mjs --en   # English receipt
 *   node scripts/demo.mjs --json # machine-readable result
 */
import { issueReceipt } from '../lib/engine.js';
import { renderReceipt } from '../lib/format.js';

const args = new Set(process.argv.slice(2));
const lang = args.has('--en') ? 'en' : 'zh';
const cwd = process.platform === 'win32' ? 'C:\\work\\demo' : '/work/demo';
const at = (rel) => (process.platform === 'win32' ? `${cwd}\\${rel}` : `${cwd}/${rel}`);

let seq = 0;
const ev = (type, data) => ({ type, seq: ++seq, time: 1_800_000_000_000 + seq * 1000, data });
const cmd = (callId, command, text, turn = 1) => [
  ev('tool/call', { turn, step: 1, callId, name: 'win_bash', arguments: JSON.stringify({ command }) }),
  ev('tool/result', {
    turn, step: 1, callId, name: 'win_bash',
    message: { role: 'tool', toolCallId: callId, source: { kind: 'tool', callId }, content: [{ type: 'text', text }], isError: false },
  }),
];

// The same shape as a real SessionLogSnapshot: a header plus session events.
const events = [
  { type: 'session', id: 'demo-session', createdAt: new Date().toISOString(), cwd },
  ev('user/message', { id: 'u-1', role: 'user', content: [{ type: 'text', text: lang === 'zh' ? '实现登录并跑一下测试。' : 'Implement sign-in and run the tests.' }], source: { kind: 'user' }, turn: 1 }),
  ev('turn/start', { turn: 1 }),
  ...cmd('c1', 'npm test', 'ℹ tests 26\nℹ suites 4\nℹ pass 26\nℹ fail 0\n'),
  ...cmd('c2', 'npm run build', 'vite v6.3.5 building for production...\n✓ built in 1.42s\n'),
  ...cmd('c3', 'git status --short', 'M src/auth.js\n?? README.md\n'),
  ...cmd('c4', 'git commit -am "Add sign-in"', '[main 3f9c2ab] Add sign-in\n 2 files changed, 84 insertions(+)\n'),
  ev('tool/call', { turn: 1, step: 1, callId: 'c5', name: 'write', arguments: JSON.stringify({ path: at('README.md'), content: '…' }) }),
  ev('tool/result', {
    turn: 1, step: 1, callId: 'c5', name: 'write',
    message: { role: 'tool', toolCallId: 'c5', source: { kind: 'tool', callId: 'c5' }, content: [{ type: 'text', text: 'Wrote README.md' }] },
    meta: { path: at('README.md'), operation: 'created' },
  }),
  ev('turn/end', { turn: 1, reason: { kind: 'complete' } }),
];

const claims = lang === 'zh'
  ? [
      { text: '26 项测试全部通过', kind: 'tests' },
      { text: '生产构建成功', kind: 'build' },
      { text: 'README.md 已写入', kind: 'files', targets: ['README.md'] },
      { text: 'https://example.com 可以访问', kind: 'live', targets: ['https://example.com'] },
      { text: '登录流程体验很顺', kind: 'note' },
    ]
  : [
      { text: 'All 26 tests pass', kind: 'tests' },
      { text: 'The production build succeeds', kind: 'build' },
      { text: 'README.md was written', kind: 'files', targets: ['README.md'] },
      { text: 'https://example.com is reachable', kind: 'live', targets: ['https://example.com'] },
      { text: 'The sign-in flow feels great', kind: 'note' },
    ];

// Deterministic probe: the demo never touches disk or network.
const files = new Map([[at('README.md').toLowerCase(), 5120]]);
const probe = {
  statFile(abs) {
    const size = files.get(String(abs).toLowerCase());
    return size == null ? { exists: false, size: 0, isDir: false } : { exists: true, size, isDir: false };
  },
  async fetchUrl() { return { status: 200, ms: 42 }; },
};

const receipt = await issueReceipt({ events, cwd, lang, claims, probe });
if (args.has('--json')) {
  console.log(JSON.stringify({ ...receipt, markdown: renderReceipt(receipt) }, null, 2));
} else {
  console.log('\n  Claim Receipt · offline demo — synthetic session events, deterministic probes\n');
  console.log(renderReceipt(receipt).split('\n').map((l) => '  ' + l).join('\n'));
  console.log('\n  One claim is deliberately left as a self-claim (·): opinions are never stamped as evidence.\n');
}
