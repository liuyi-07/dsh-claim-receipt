import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apply, guidanceFor, inject, name, RECEIPT_GUIDANCE } from '../index.js';
import { CWD, session, user, turnStart, command, resetSeq } from './helpers.mjs';

function fakePluginHost(snapshot) {
  const registered = { tools: [], sections: [], disposers: [] };
  const sctx = {
    tools: { register(def) { registered.tools.push(def); return () => {}; } },
    systemPrompt: { section(sec) { registered.sections.push(sec); return () => {}; } },
    effect(fn) { const d = fn(); if (typeof d === 'function') registered.disposers.push(d); },
  };
  const ctx = {
    sessionQuery: { readSession: async (id) => { registered.readFor = id; return snapshot; } },
    inject(names, fn) { fn(sctx); },
  };
  apply(ctx);
  return { registered, tool: registered.tools.find((t) => t.name === 'receipt') };
}

function fixture(lang = 'zh') {
  resetSeq(1000);
  return {
    session: { ...session(), id: 's-real', cwd: CWD },
    inheritedEventCount: 0,
    events: [
      { ...session(), id: 's-real' },
      user(lang === 'zh' ? '跑一下测试然后告诉我。' : 'Run the tests and tell me.', 1001, 4),
      turnStart(4, 1002),
      ...command('cmd-1', 'npm test', 'ℹ tests 26\nℹ pass 26\nℹ fail 0\n', { turn: 4 }),
    ],
  };
}

test('plugin metadata: inject list, guidance section and tool are registered', () => {
  const snap = fixture('zh');
  const { registered, tool } = fakePluginHost(snap);
  assert.deepEqual(inject, ['tools', 'systemPrompt', 'sessionQuery']);
  assert.equal(name, 'dsh-claim-receipt');
  assert.equal(registered.tools.length, 1);
  assert.equal(tool.name, 'receipt');
  assert.equal(typeof tool.execute, 'function');
  assert.equal(typeof tool.output.render, 'function');
  assert.equal(tool.parameters.type, 'object');
  assert.deepEqual(tool.parameters.required, ['claims']);
  assert.deepEqual(tool.parameters.properties.claims.items.properties.kind.enum, ['auto', 'tests', 'build', 'files', 'live', 'git', 'note']);
  assert.equal(registered.sections.length, 1);
  assert.equal(registered.sections[0].name, 'dsh-claim-receipt:usage');
  assert.equal(registered.sections[0].order, 900);
  assert.equal(registered.sections[0].text, RECEIPT_GUIDANCE);
  assert.match(RECEIPT_GUIDANCE, /receipt/);
  assert.match(RECEIPT_GUIDANCE, /VERBATIM/);
  assert.match(RECEIPT_GUIDANCE, /fenced code block/);
  assert.equal(registered.disposers.length, 2, 'both registrations return disposers');
});

test('execute reads the active session snapshot and returns a rendered receipt', async () => {
  const snap = fixture('zh');
  const { registered, tool } = fakePluginHost(snap);
  const value = await tool.execute({ claims: [{ text: '26 项测试全部通过', kind: 'tests' }] }, { agent: { id: 's-real' } });
  assert.equal(registered.readFor, 's-real');
  assert.equal(value.status, 'backed');
  assert.deepEqual(value.counts, { ok: 1, failed: 0, missing: 0, note: 0 });
  assert.match(value.number, /^\d{8}-[0-9A-F]{8}$/);
  assert.match(value.receipt, /^╭─ CLAIM RECEIPT · 验收回执 /);
  assert.ok(value.receipt.includes('✓ 26 项测试全部通过'));
  assert.ok(value.receipt.includes('26 passed · exit 0'));
  assert.match(value.guidance, /VERBATIM/);
  const blocks = tool.output.render({ claims: [] }, value);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].type, 'text');
  assert.ok(blocks[0].text.startsWith(value.receipt));
  assert.ok(blocks[0].text.endsWith(value.guidance));
});

test('execute localizes by the user message when lang is omitted, and honours explicit lang', async () => {
  const zh = fakePluginHost(fixture('zh'));
  const a = await zh.tool.execute({ claims: [{ text: 'All 26 tests pass', kind: 'tests' }] }, { agent: { id: 's-real' } });
  assert.match(a.receipt, /验收回执/);

  const en = fakePluginHost(fixture('en'));
  const b = await en.tool.execute({ claims: [{ text: 'All 26 tests pass', kind: 'tests' }], lang: 'en' }, { agent: { id: 's-real' } });
  assert.match(b.receipt, /^╭─ CLAIM RECEIPT /);

  const c = await en.tool.execute({ claims: [{ text: '26 项测试全部通过', kind: 'tests' }], lang: 'zh' }, { agent: { id: 's-real' } });
  assert.match(c.receipt, /验收回执/);
});

test('execute rejects without an agent session and propagates claim validation errors', async () => {
  const { tool } = fakePluginHost(fixture('zh'));
  await assert.rejects(() => tool.execute({ claims: [{ text: 'x', kind: 'note' }] }, {}), /no active agent session/);
  await assert.rejects(() => tool.execute({ claims: [] }, { agent: { id: 's-real' } }), /at least one claim/);
  await assert.rejects(() => tool.execute({}, { agent: { id: 's-real' } }), /must be an array/);
});

test('guidanceFor reflects receipt status', () => {
  assert.match(guidanceFor({ status: 'backed', counts: { ok: 2, failed: 0, missing: 0, note: 0 } }), /All claims backed.*VERBATIM/);
  assert.match(guidanceFor({ status: 'unbacked', counts: { ok: 1, failed: 1, missing: 2, note: 0 } }), /Not ready: 1 contradicted.*2 unproven/);
  assert.match(guidanceFor({ status: 'self', counts: { ok: 0, failed: 0, missing: 0, note: 1 } }), /self-claims only/);
});
