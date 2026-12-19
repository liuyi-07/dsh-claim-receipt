import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderReceipt, displayWidth, wrap, truncate, RECEIPT_WIDTH } from '../lib/format.js';
import { issueReceipt } from '../lib/engine.js';
import { CWD, session, user, turnStart, command, writeCall, makeProbe, at, resetSeq } from './helpers.mjs';

const NOW = Date.UTC(2026, 11, 19, 8, 30, 0);
/** Strip box-drawing prefixes and all whitespace so wrapped text can be compared. */
const flat = (md) => md.split('\n').map((l) => l.replace(/^[│├╭╰]\s?/, '').replace(/─+/g, '')).join('').replace(/\s+/g, '');

function makeEvents(lang = 'zh') {
  resetSeq(900);
  return [
    session(),
    user(lang === 'zh' ? '测试通过了吗？' : 'Do the tests pass?', 901, 1),
    turnStart(1, 902),
    ...command('c1', 'npm test', 'ℹ tests 26\nℹ pass 26\n', { turn: 1 }),
    ...command('c2', 'git status', 'clean', { turn: 1 }),
    ...writeCall('w1', 'write', at(CWD, 'README.md'), { turn: 1 }),
  ];
}

test('display width: CJK and fullwidth count as two columns', () => {
  assert.equal(displayWidth('abc'), 3);
  assert.equal(displayWidth('验收回执'), 8);
  assert.equal(displayWidth('A·B'), 3);
  assert.equal(displayWidth('中文abc'), 7);
  assert.equal(displayWidth(''), 0);
});

test('wrap respects display width and never drops content', () => {
  const s = '这是一段很长的中文声明，用来测试自动换行不会超过回执宽度，也不会丢字。' + ' mixed English words follow here.';
  const lines = wrap(s, 40);
  assert.ok(lines.length > 1);
  for (const l of lines) assert.ok(displayWidth(l) <= 40, `too wide: ${l}`);
  assert.equal(lines.join('').replace(/\s+/g, ''), s.replace(/\s+/g, ''));
  assert.deepEqual(wrap('', 10), ['']);
  assert.deepEqual(wrap('   ', 10), ['']);
});

test('truncate keeps short text and adds an ellipsis only when needed', () => {
  assert.equal(truncate('short', 20), 'short');
  const t = truncate('x'.repeat(80), 20);
  assert.ok(t.endsWith('…'));
  assert.ok(displayWidth(t) <= 20);
  assert.equal(truncate('a\n\nb', 20), 'a b');
});

test('zh receipt: fully backed, width-bounded, stamped and parseable', async () => {
  const receipt = await issueReceipt({
    events: makeEvents('zh'), cwd: CWD, now: NOW, probe: makeProbe({ [at(CWD, 'README.md')]: 5120 }, {}),
    claims: [
      { text: '26 项测试全部通过', kind: 'tests' },
      { text: 'README.md 已写入', kind: 'files', targets: ['README.md'] },
      { text: '代码结构清晰，后续易于维护', kind: 'note' },
    ],
  });
  const md = renderReceipt(receipt);
  const lines = md.split('\n');
  for (const l of lines) assert.ok(displayWidth(l) <= RECEIPT_WIDTH, `line too wide (${displayWidth(l)}): ${l}`);
  assert.equal(lines[0].startsWith('╭─ CLAIM RECEIPT · 验收回执 '), true);
  assert.equal(lines.at(-1), '╰' + '─'.repeat(RECEIPT_WIDTH - 1));
  assert.ok(lines.every((l) => l.startsWith('│') || l.startsWith('├') || l.startsWith('╭') || l.startsWith('╰')));
  assert.ok(md.includes(`No. ${receipt.number}`));
  assert.match(md, /2026-12-19 08:30 UTC · 第 1 轮 · 3 次调用/);
  assert.ok(md.includes('├─ 全部有据 '));
  assert.ok(md.includes('✓ 2 有据 ✗ 0 不符 ○ 0 未见凭据'));
  assert.ok(md.includes('· 1 自述'));
  assert.ok(md.includes('✓ 26 项测试全部通过'));
  assert.ok(md.includes('npm test · 26 passed · exit 0'));
  assert.ok(md.includes('README.md · 5.0 KB · 本轮写入且磁盘上存在'));
  assert.ok(md.includes('自述：代码结构清晰，后续易于维护'));
  assert.ok(flat(md).includes('凭据取自本会话工具记录，仅核对所列声明。'));
  assert.equal(lines.filter((l) => l === '│').length >= 3, true);
});

test('en receipt: localized labels, stamp and footer', async () => {
  const receipt = await issueReceipt({
    events: makeEvents('en'), cwd: CWD, now: NOW, probe: makeProbe({}, {}),
    claims: [{ text: 'All 26 tests pass', kind: 'tests' }, { text: 'The design feels premium', kind: 'note' }],
  });
  assert.equal(receipt.lang, 'en');
  const md = renderReceipt(receipt);
  assert.ok(md.startsWith('╭─ CLAIM RECEIPT '));
  assert.ok(md.includes('├─ FULLY BACKED '));
  assert.match(md, /2026-12-19 08:30 UTC · T1 · 3 calls/);
  assert.ok(md.includes('✓ 1 backed ✗ 0 contradicted ○ 0 unproven'));
  assert.ok(md.includes('· 1 self-claim'));
  assert.ok(md.includes('Self-claim: The design feels premium'));
  assert.ok(flat(md).includes("Evidence:thissession'sowntoolrecord;onlythelistedclaimsarechecked."));
});

test('busy turns keep the call count together on its own meta line', () => {
  const r = {
    version: '0.1.0', lang: 'zh', number: '20261219-ABCDEF12', generatedAt: NOW, turn: 5, toolCalls: 167,
    status: 'backed', counts: { ok: 1, failed: 0, missing: 0, note: 0 },
    items: [{ claim: '测试通过', kind: 'tests', status: 'ok', detail: 'npm test · 30 passed · exit 0', evidenceSeqs: [] }],
  };
  const lines = renderReceipt(r).split('\n');
  assert.ok(lines.some((l) => l.endsWith('2026-12-19 08:30 UTC · 第 5 轮')));
  assert.ok(lines.some((l) => l.includes('│    · 167 次调用')));
  for (const l of lines) assert.ok(displayWidth(l) <= RECEIPT_WIDTH, `line too wide: ${l}`);
});

test('unbacked receipt is visibly stamped and orders ok → failed → missing → note', async () => {
  resetSeq(950);
  const events = [session(), user('好了吗', 951, 1), turnStart(1, 952), ...command('c1', 'npm test', 'fail 1\n[exit code: 1]', { turn: 1 })];
  const receipt = await issueReceipt({
    events, cwd: CWD, now: NOW, probe: makeProbe({}, { 'https://no.test/': { error: 'timeout' } }),
    claims: [
      { text: '整体完成', kind: 'note' },
      { text: '测试通过', kind: 'tests' },
      { text: '页面可访问 https://no.test/', kind: 'live' },
      { text: '构建成功', kind: 'build' },
    ],
  });
  const md = renderReceipt(receipt);
  assert.ok(md.includes('├─ 有未核实项 '));
  assert.ok(md.includes('✗ 测试通过'));
  assert.ok(md.includes('npm test · exit 1'));
  assert.ok(md.includes('○ 构建成功'));
  assert.ok(md.includes('○ 页面可访问 https://no.test/'));
  assert.ok(md.includes('timeout'));
  assert.ok(md.includes('自述：整体完成'));
  assert.ok(flat(md).includes('✗/○不算完成；回执不是质量担保。'));
  // failed items must be printed before missing, notes last
  assert.ok(md.indexOf('✗ 测试通过') < md.indexOf('○ 构建成功'));
  assert.ok(md.indexOf('○ 构建成功') < md.indexOf('自述：整体完成'));
});

test('self-only receipt says so; no fake backed stamp', async () => {
  resetSeq(970);
  const events = [session(), user('聊聊', 971, 1), turnStart(1, 972)];
  const r = await issueReceipt({ events, cwd: CWD, now: NOW, claims: [{ text: '我觉得这个方向可行', kind: 'note' }] });
  const md = renderReceipt(r);
  assert.equal(r.status, 'self');
  assert.ok(md.includes('├─ 仅自述 '));
  assert.ok(md.includes('· 1 自述'));
});

test('very long claims, URLs and notes stay inside the receipt width', async () => {
  resetSeq(990);
  const longText = '这是一条非常非常长的声明'.repeat(12) + ' with a long tail of English words that keeps going and going ' + 'x'.repeat(120);
  const longUrl = 'https://example.test/' + 'a'.repeat(120);
  const events = [session(), user('long', 991, 1), turnStart(1, 992), ...command('c', 'npm test', 'ℹ pass 3', { turn: 1 })];
  const r = await issueReceipt({ events, cwd: CWD, now: NOW, probe: makeProbe({}, { [longUrl]: { status: 200, ms: 8 } }), claims: [{ text: longText.slice(0, 300), kind: 'tests' }, { text: 'ok ' + longUrl, kind: 'live', targets: [longUrl] }, { text: 'short note', kind: 'note' }] });
  const md = renderReceipt(r);
  for (const l of md.split('\n')) assert.ok(displayWidth(l) <= RECEIPT_WIDTH, `line too wide (${displayWidth(l)}): ${l}`);
});
