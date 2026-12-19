import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  issueReceipt, selectTurn, commandExit, passedCount, inferKind, normalizeClaims, detectLang, CLAIM_KINDS,
} from '../lib/engine.js';
import { CWD, session, ev, user, turnStart, turnEnd, command, writeCall, patchCall, makeProbe, at, resetSeq } from './helpers.mjs';

const NOW = Date.UTC(2026, 11, 19, 8, 30, 0);

function sceneTurns() {
  resetSeq(100);
  return [
    session(),
    user('帮我修一下这个项目', 101),
    // ----- turn 1: a failing test that must NOT leak into turn 3 -----
    turnStart(1, 102),
    ...command('t1-test', 'npm test', 'ℹ fail 9\n[exit code: 1]', { turn: 1 }),
    ...writeCall('t1-w', 'write', at(CWD, 'old.txt'), { turn: 1 }),
    turnEnd(1, 110),
    // ----- turn 3 (current) -----
    turnStart(3, 200),
    user('跑测试、写文档、部署并提交。', 201, 3),
    ...command('c-test', 'cd site && npm test', 'ℹ tests 26\nℹ pass 26\nℹ fail 0\n', { turn: 3 }),
    ...writeCall('c-write', 'write', at(CWD, 'docs/x.md'), { turn: 3 }),
    ...patchCall('c-patch', ['README.md'], { turn: 3 }),
    ...command('c-git', 'git commit -m "docs: receipt"', '[main 5f2a1c3] docs: receipt\n 1 file changed\n', { turn: 3 }),
    ev('tool/call', { turn: 3, step: 5, callId: 'c-receipt', name: 'receipt', arguments: '{"claims":[]}' }, 240),
    ev('tool/result', { turn: 3, step: 5, message: { role: 'tool', toolCallId: 'c-receipt', source: { kind: 'tool', callId: 'c-receipt' }, content: [{ type: 'text', text: 'old receipt' }] } }, 241),
  ];
}

test('happy path: back-feeds evidence from the current turn only (zh)', async () => {
  const events = sceneTurns();
  const probe = makeProbe({ [at(CWD, 'docs/x.md')]: 2048, [at(CWD, 'README.md')]: 1536 }, { 'https://example.test/': { status: 200, ms: 123 } });
  const r = await issueReceipt({
    events, cwd: CWD, now: NOW, probe,
    claims: [
      { text: '所有 26 项测试通过', kind: 'tests' },
      { text: 'README.md 与 docs/x.md 已落盘', kind: 'files', targets: ['README.md', 'docs/x.md'] },
      { text: '演示站已上线 https://example.test/', kind: 'auto' },
    ],
  });
  assert.equal(r.lang, 'zh');
  assert.equal(r.turn, 3);
  assert.equal(r.status, 'backed');
  assert.deepEqual(r.counts, { ok: 3, failed: 0, missing: 0, note: 0 });
  assert.equal(r.toolCalls, 4, 'receipt call itself is excluded; earlier turns are not counted');
  assert.deepEqual(r.items.map((i) => i.status), ['ok', 'ok', 'ok']);
  assert.match(r.items[0].detail, /26 passed/);
  assert.match(r.items[0].detail, /exit 0/);
  assert.match(r.items[1].detail, /docs\/x\.md/);
  assert.match(r.items[1].detail, /2\.0 KB/);
  assert.match(r.items[1].detail, /1\.5 KB/);
  assert.equal(r.items[2].kind, 'live');
  assert.match(r.items[2].detail, /HTTP 200/);
  assert.match(r.items[2].detail, /123 ms/);
  assert.match(r.number, /^20261219-[0-9A-F]{8}$/);
  assert.equal(r.hash, r.number.slice(-8));
  assert.equal(r.generatedAt, '2026-12-19T08:30:00.000Z');
  assert.deepEqual(probe.fetched, ['https://example.test/']);
  assert.ok(r.items[1].evidenceSeqs.length >= 2);
});

test('identical inputs → identical hash; changed claim → different hash', async () => {
  const events = sceneTurns();
  const probe = makeProbe({ [at(CWD, 'docs/x.md')]: 10 }, {});
  const a = await issueReceipt({ events, cwd: CWD, now: NOW, probe, claims: [{ text: '测试通过', kind: 'tests' }] });
  const b = await issueReceipt({ events, cwd: CWD, now: NOW, probe, claims: [{ text: '测试通过', kind: 'tests' }] });
  const c = await issueReceipt({ events, cwd: CWD, now: NOW, probe, claims: [{ text: '测试全部通过', kind: 'tests' }] });
  assert.equal(a.number, b.number);
  assert.notEqual(a.number, c.number);
});

test('contradicted, missing, unproven and self-claims are reported distinctly', async () => {
  resetSeq(300);
  const events = [
    session(),
    user('完成了吗？', 301, 2),
    turnStart(2, 302),
    ...command('f-test', 'pytest -q', '2 failed, 3 passed\n[exit code: 1]', { turn: 2 }),
    ...writeCall('f-w', 'write', at(CWD, 'present.md'), { turn: 2 }),
    ...command('f-git', 'git push origin main', 'error: failed to push\n[exit code: 128]', { turn: 2 }),
  ];
  const probe = makeProbe({ [at(CWD, 'present.md')]: 10, [at(CWD, 'existing-not-written.md')]: 99 }, { 'https://dead.test/': { error: 'ENOTFOUND' }, 'https://missing.test/404': { status: 404, ms: 7 } });
  const r = await issueReceipt({
    events, cwd: CWD, now: NOW, probe,
    claims: [
      { text: '测试通过', kind: 'tests' },
      { text: '构建成功', kind: 'build' },
      { text: 'https://dead.test/ 可访问', kind: 'live' },
      { text: 'https://missing.test/404 is live', kind: 'live' },
      { text: 'present.md 已写入', kind: 'files', targets: ['present.md'] },
      { text: 'nope.md 已写入', kind: 'files', targets: ['nope.md'] },
      { text: '已推送到 GitHub', kind: 'git' },
    ],
  });
  assert.equal(r.status, 'unbacked');
  assert.deepEqual(r.items.map((i) => i.status), ['failed', 'missing', 'missing', 'failed', 'ok', 'failed', 'failed']);
  assert.deepEqual(r.counts, { ok: 1, failed: 4, missing: 2, note: 0 });
  assert.match(r.items[0].detail, /pytest -q/);
  assert.match(r.items[0].detail, /exit 1/);
  assert.match(r.items[1].detail, /没有找到构建命令/);
  assert.match(r.items[2].detail, /ENOTFOUND/);
  assert.match(r.items[3].detail, /HTTP 404/);
  assert.match(r.items[5].detail, /不存在/);
  assert.match(r.items[6].detail, /exit 128/);
  assert.equal(r.lang, 'zh');
});

test('explicit en + auto kind inference covers tests/build/files/git/live/note', async () => {
  resetSeq(400);
  const events = [
    session(), user('Did you finish?', 401, 1), turnStart(1, 402),
    ...command('c1', 'pnpm run build', 'vite v6 built in 1.2s\n', { turn: 1 }),
    ...command('c2', 'git push origin main', '   5f2a1c3..7d8e9f0  main -> main\n', { turn: 1 }),
    ...writeCall('c3', 'write', at(CWD, 'out.txt'), { turn: 1 }),
    ...command('c4', 'npm run test:e2e', '  10 passed (4.2s)\n', { turn: 1 }),
  ];
  const probe = makeProbe({ [at(CWD, 'out.txt')]: 512 }, { 'https://x.test/ok': { status: 302, ms: 55 } });
  const claims = [
    { text: 'All tests pass', kind: 'auto' },
    { text: 'The build succeeded', kind: 'auto' },
    { text: 'Wrote files this turn', kind: 'auto' },
    { text: 'Pushed the commit 7d8e9f0', kind: 'auto' },
    { text: 'See https://x.test/ok.', kind: 'auto' },
    { text: 'The palette feels calm', kind: 'auto' },
  ];
  const r = await issueReceipt({ events, cwd: CWD, now: NOW, probe, claims });
  assert.equal(r.lang, 'en');
  assert.deepEqual(r.items.map((i) => i.kind), ['tests', 'build', 'files', 'git', 'live', 'note']);
  assert.deepEqual(r.items.map((i) => i.status), ['ok', 'ok', 'ok', 'ok', 'ok', 'note']);
  assert.match(r.items[0].detail, /10 passed/);
  assert.match(r.items[1].detail, /pnpm run build/);
  assert.match(r.items[2].detail, /1 file\(s\) written this turn/);
  assert.match(r.items[3].detail, /7d8e9f0/);
  assert.match(r.items[4].detail, /HTTP 302/);
  assert.deepEqual(probe.fetched, ['https://x.test/ok'], 'trailing period is stripped from URL');
});

test('commandExit: bracket trailer beats success, isError without trailer is failure', () => {
  assert.equal(commandExit({ text: 'ok' }), 0);
  assert.equal(commandExit({ text: 'out\n[exit code: 1]' }), 1);
  assert.equal(commandExit({ text: '[exit code: 127]' }), 127);
  assert.equal(commandExit({ text: 'out\n[exit code: 0]', isError: true }), 0);
  assert.equal(commandExit({ text: 'tool blew up', isError: true }), 1);
  assert.equal(commandExit(null), null);
});

test('passedCount reads common runners, returns null when unknown', () => {
  assert.equal(passedCount('ℹ tests 26\nℹ suites 1\nℹ pass 26\nℹ fail 0'), 26);
  assert.equal(passedCount('  26 passed (12.3s)'), 26);
  assert.equal(passedCount('Tests: 5 passed, 5 total'), 5);
  assert.equal(passedCount('8 项测试全部通过'), 8);
  assert.equal(passedCount('3/3 passed'), 3);
  assert.equal(passedCount('build ok'), null);
});

test('inferKind maps natural language to the right evidence', () => {
  assert.equal(inferKind('Deployed at https://a.test'), 'live');
  assert.equal(inferKind('所有 26 项测试通过'), 'tests');
  assert.equal(inferKind('生产构建成功'), 'build');
  assert.equal(inferKind('已推送到 GitHub'), 'git');
  assert.equal(inferKind('README.md 已落盘'), 'files');
  assert.equal(inferKind('Wrote README.md'), 'files');
  assert.equal(inferKind('交互很流畅'), 'note');
});

test('apply_patch with empty meta.diffs: paths come from the patch and result', async () => {
  resetSeq(500);
  const events = [
    session(), user('改一下', 501, 1), turnStart(1, 502),
    ...patchCall('p1', ['notes/todo.md', 'a b.txt'], { turn: 1 }),
  ];
  const probe = makeProbe({ [at(CWD, 'notes/todo.md')]: 12, [at(CWD, 'a b.txt')]: 34 }, {});
  const r = await issueReceipt({ events, cwd: CWD, now: NOW, probe, claims: [{ text: '已修改 notes/todo.md 与 a b.txt', kind: 'files', targets: ['notes/todo.md', 'a b.txt'] }] });
  assert.equal(r.items[0].status, 'ok');
  assert.match(r.items[0].detail, /notes\/todo\.md/);
  assert.equal(r.items[0].evidenceSeqs.length, 1);
});

test('default files claim checks every file written this turn; none written → missing', async () => {
  resetSeq(520);
  const events = [session(), user('写文件', 521, 1), turnStart(1, 522), ...writeCall('w1', 'write', at(CWD, 'a.txt'), { turn: 1 }), ...writeCall('w2', 'edit', at(CWD, 'b.txt'), { turn: 1 }), ...writeCall('w3', 'write', at(CWD, 'failed.txt'), { turn: 1, isError: true })];
  const probe = makeProbe({ [at(CWD, 'a.txt')]: 100, [at(CWD, 'b.txt')]: 200 }, {});
  const r = await issueReceipt({ events, cwd: CWD, now: NOW, probe, claims: [{ text: '文件已写入', kind: 'files' }] });
  assert.equal(r.items[0].status, 'ok');
  assert.match(r.items[0].detail, /2 个文件/);
  assert.doesNotMatch(r.items[0].detail, /failed\.txt/);

  const empty = [session(), user('写文件', 521, 1), turnStart(1, 522)];
  const r2 = await issueReceipt({ events: empty, cwd: CWD, now: NOW, probe, claims: [{ text: '文件已写入', kind: 'files' }] });
  assert.equal(r2.items[0].status, 'missing');
  assert.match(r2.items[0].detail, /没有写入任何文件/);
});

test('default files claim fails if a written file vanished from disk', async () => {
  resetSeq(540);
  const events = [session(), user('x', 541, 1), turnStart(1, 542), ...writeCall('w1', 'write', at(CWD, 'gone.txt'), { turn: 1 })];
  const r = await issueReceipt({ events, cwd: CWD, now: NOW, probe: makeProbe({}, {}), claims: [{ text: '文件已写入', kind: 'files' }] });
  assert.equal(r.items[0].status, 'failed');
});

test('git: only the last relevant command counts; status/remote commands are not evidence', async () => {
  resetSeq(560);
  const events = [session(), user('x', 561, 1), turnStart(1, 562), ...command('g1', 'git status', 'nothing to commit', { turn: 1 })];
  const r = await issueReceipt({ events, cwd: CWD, now: NOW, probe: makeProbe({}, {}), claims: [{ text: '已推送', kind: 'git' }] });
  assert.equal(r.items[0].status, 'missing');

  const events2 = [session(), user('x', 561, 1), turnStart(1, 562), ...command('g1', 'git push', 'ok', { turn: 1 }), ...command('g2', 'git push --force-with-lease', 'rejected\n[exit code: 1]', { turn: 1 })];
  const r2 = await issueReceipt({ events: events2, cwd: CWD, now: NOW, probe: makeProbe({}, {}), claims: [{ text: '已推送', kind: 'git' }] });
  assert.equal(r2.items[0].status, 'failed');
  assert.equal(r2.items[0].evidenceSeqs.length, 1);
});

test('live probe: unreachable → missing; mixed ok+404 → failed; body is never needed', async () => {
  const events = [session(), user('x', 601, 1), turnStart(1, 602)];
  const probe = makeProbe({}, { 'https://ok.test/': { status: 204, ms: 5 }, 'https://bad.test/': { status: 500, ms: 9 }, 'https://err.test/': { error: 'timeout' } });
  const r1 = await issueReceipt({ events, cwd: CWD, now: NOW, probe, claims: [{ text: '站点可访问', kind: 'live', targets: ['https://ok.test/', 'https://err.test/'] }] });
  assert.equal(r1.items[0].status, 'missing');
  const r2 = await issueReceipt({ events, cwd: CWD, now: NOW, probe, claims: [{ text: '站点可访问', kind: 'live', targets: ['https://ok.test/', 'https://bad.test/'] }] });
  assert.equal(r2.items[0].status, 'failed');
  const r3 = await issueReceipt({ events, cwd: CWD, now: NOW, probe, claims: [{ text: '站点可访问', kind: 'live' }] });
  assert.equal(r3.items[0].status, 'missing');
});

test('turn slicing: prefers latest turn/start; completed older turn is ignored; fallback after last user msg', async () => {
  const events = sceneTurns();
  const latest = selectTurn(events);
  assert.equal(latest.turn, 3);
  assert.equal(latest.endSeq, null);
  assert.equal(latest.events.filter((e) => e.data?.turn === 1).length, 0, 'turn 1 events excluded');
  const older = selectTurn(events, 1);
  assert.equal(older.turn, 1);
  assert.ok(older.endSeq != null);
  assert.ok(older.events.length > 0);

  resetSeq(700);
  const bare = [user('first', 701, 1), ...command('a', 'npm test', 'pass 1', { turn: 1 })];
  resetSeq(709);
  bare.push(user('second', 710, 2));
  resetSeq(710);
  bare.push(...command('b', 'npm test', 'pass 2', { turn: 2 }));
  const t = selectTurn(bare);
  assert.equal(t.turn, 2);
  assert.ok(t.events.every((e) => e.seq > 710));
});

test('detectLang: explicit wins; otherwise last user message decides', () => {
  resetSeq(720);
  const zh = [user('请帮我', 721), user('continue please', 722)];
  assert.equal(detectLang(zh, 'auto'), 'en');
  assert.equal(detectLang(zh, 'zh'), 'zh');
  assert.equal(detectLang([user('你好', 723)], undefined), 'zh');
  assert.equal(detectLang([], undefined), 'en');
});

test('detectLang ignores harness reminders that are stored as user messages', () => {
  resetSeq(730);
  const reminder = ev('user/message', {
    id: 'u-reminder', role: 'user',
    content: [{ type: 'text', text: '<system-reminder>\nTime sampled while preparing turn 5, step 48.\n</system-reminder>' }],
    source: { kind: 'time-context', form: 'snapshot' },
  }, 731);
  assert.equal(detectLang([user('用中文回答', 730), reminder], 'auto'), 'zh');
  assert.equal(detectLang([reminder], 'auto'), 'en');
});

test('evidence lines drop leading cd hops so they name the check', async () => {
  resetSeq(740);
  const events = [
    session(), user('跑一下测试', 741),
    ...command('c-cd', 'cd "/work/my project" && npm test 2>&1 | tail -5', 'ℹ pass 3\n', { turn: 2 }),
  ];
  const r = await issueReceipt({ events, cwd: CWD, now: NOW, turn: 2, claims: [{ text: '3 项测试通过', kind: 'tests' }] });
  assert.match(r.items[0].detail, /^npm test 2>&1 \| tail -5 · 3 passed · exit 0$/);
});

test('normalizeClaims validates shape and bounds', () => {
  assert.throws(() => normalizeClaims(undefined), /must be an array/);
  assert.throws(() => normalizeClaims([]), /at least one/);
  assert.throws(() => normalizeClaims(Array.from({ length: 9 }, (_, i) => ({ text: `c${i}` }))), /at most 8/);
  assert.throws(() => normalizeClaims([{ text: '   ' }]), /empty/);
  assert.throws(() => normalizeClaims([{ text: 'x'.repeat(301) }]), /longer than 300/);
  const n = normalizeClaims([{ text: '  a   b  ', kind: 'bogus', targets: ['z', '', 3] }]);
  assert.deepEqual(n, [{ text: 'a b', kind: 'auto', targets: ['z'] }]);
  for (const k of ['tests', 'build', 'files', 'live', 'git', 'note', 'auto']) assert.ok(CLAIM_KINDS.includes(k));
});
