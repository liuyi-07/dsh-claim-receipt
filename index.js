/**
 * dsh-claim-receipt · DeepSeek Harness host plugin
 *
 * Registers the `receipt` tool and a short system-prompt section. Before answering,
 * the agent lists the completion claims it is about to make; the tool checks each one
 * against THIS turn's own tool records (exit codes, written files, live HTTP, git)
 * and returns a receipt to paste verbatim at the end of the answer.
 */
import { CLAIM_KINDS, MAX_CLAIMS, VERSION, issueReceipt } from './lib/engine.js';
import { renderReceipt } from './lib/format.js';
import { createProbe } from './lib/probes.js';

export const name = 'dsh-claim-receipt';
export const inject = ['tools', 'systemPrompt', 'sessionQuery'];

export const RECEIPT_GUIDANCE = [
  '## Claim Receipt · 验收回执',
  'When a turn did checkable work (code, files, tests, builds, live URLs, git), finish with a receipt so the user can see what is actually backed by evidence.',
  '1. After the work is done and verified, and BEFORE your final answer, call the `receipt` tool with `claims`: 1–5 short, checkable sentences you are about to state as done, each with `kind`: tests | build | files | live | git (or auto). These are claims about what already happened in this turn — not plans and not new work.',
  '   - tests / build: say what passed or built, e.g. "All 26 tests pass", "The production build succeeds". The tool reads the exit code of this turn\'s last matching command (npm/pnpm test, node --test, pytest, vitest, jest, cargo test, …; build equivalents).',
  '   - files: say which files were written, e.g. "README.md and license were written", and put paths in `targets` (relative to the workspace).',
  '   - live: say a URL is live, e.g. "The site is live at https://…" (the URL may be given in `targets`); the tool fetches it now and reports the HTTP status.',
  '   - git: say what was committed or pushed; the tool reads this turn\'s last git commit/push/tag command.',
  '   - Opinions, plans, estimates, quality judgements ("beautiful", "fast", "production-ready") are not checkable: keep them out of `claims` and in the normal prose.',
  '2. Only ✓ items count as backed. If any item is ○ (no matching tool record) or ✗ (the record contradicts it): do not present it as done. Either run the missing check and call `receipt` again with that claim (the new record now exists), or rewrite/remove the claim and call again.',
  '3. Append the returned receipt VERBATIM, inside a fenced code block, as the very last element of your final answer — nothing after it. Never edit, renumber or recompute the receipt by hand. If you called the tool several times, append only the final receipt.',
  '4. Skip the tool entirely for pure conversation, questions, or turns where you verified nothing. Never claim a receipt exists without having called the tool. `lang` defaults to auto (zh for Chinese users, en otherwise).',
].join('\n');

const TOOL_DESCRIPTION = [
  'Issue a Claim Receipt (验收回执) that checks your completion claims one by one against the CURRENT turn\'s own tool records, then returns a plain-text receipt for the end of your final answer.',
  '',
  'How it works: it reads the active session snapshot (sessionQuery.readSession) and considers only the latest turn (from its turn/start). Nothing from earlier turns or from memory is used as evidence.',
  ' • kind "tests" / "build": exit code of the last matching command in this turn (npm/pnpm/yarn/bun test|build, node --test, pytest, vitest, jest, cargo/go/dotnet, tsc, vite build, make, …). Non-zero exit → ✗. Test pass counts are parsed from the output when present.',
  ' • kind "files": every path in `targets` must have been written/edited in this turn AND exist on disk now (size is stat-ed). Without targets, all files written in this turn are checked.',
  ' • kind "live": performs a real HTTP GET (follows redirects, 8 s timeout). 2xx/3xx → ✓; other status → ✗; unreachable/timeout → ○. URLs come from `targets` or are extracted from the claim text.',
  ' • kind "git": last git commit/push/tag/merge/rebase command in this turn and its exit code.',
  ' • kind "note" (or auto-inferred prose with nothing checkable): shown as a self-claim "·", never as backed evidence.',
  'Language: zh/en; auto follows the latest user message. The returned text contains the finished receipt; append it verbatim in a fenced code block at the very end of the final answer, or — if items are ○/✗ — fix the claims and call again first.',
  'Returns JSON {receipt, status, counts, number} where `receipt` is the formatted markdown text.',
].join('\n');

function toolParameters() {
  return {
    type: 'object',
    properties: {
      claims: {
        type: 'array',
        description: `1–${MAX_CLAIMS} short completion claims about THIS turn, each checkable. Example: [{"text":"All 26 tests pass","kind":"tests"},{"text":"README.md and LICENSE were written","kind":"files","targets":["README.md","LICENSE"]},{"text":"The demo is live at https://example.com","kind":"live"}].`,
        items: {
          type: 'object',
          properties: {
            text: { type: 'string', description: 'The claim as you will state it in the answer — one sentence, specific, affirmative, present/past tense.' },
            kind: { type: 'string', enum: CLAIM_KINDS, description: 'Evidence to look for: tests, build, files, live, git. auto infers from the text; note = explicit self-claim (never backed).' },
            targets: {
              type: 'array',
              items: { type: 'string' },
              description: 'Only for files (relative or absolute paths that must have been written THIS turn and exist now) and live (URLs). Optional otherwise.',
            },
          },
          required: ['text'],
        },
      },
      lang: { type: 'string', enum: ['auto', 'zh', 'en'], description: 'Receipt language. Default auto: zh when the latest user message contains Chinese, else en.' },
    },
    required: ['claims'],
  };
}

function toolOutputSchema() {
  return {
    type: 'object',
    properties: {
      receipt: { type: 'string' },
      status: { type: 'string' },
      number: { type: 'string' },
      counts: { type: 'object' },
    },
    required: ['receipt', 'status', 'counts'],
  };
}

/** Text appended after the receipt in the tool result. NOT part of the receipt. */
export function guidanceFor(receipt) {
  const { counts } = receipt;
  if (receipt.status === 'unbacked') {
    return `⚠ Not ready: ${counts.failed} contradicted (✗) and ${counts.missing} unproven (○). Do not present ○/✗ claims as done. Run the missing checks (their records are added to this turn) and call receipt again with the claims, or rewrite/remove them and call again. Then append the final receipt verbatim inside a fenced code block as the very last thing in your final answer.`;
  }
  if (receipt.status === 'self') {
    return 'No machine-checkable evidence was matched (self-claims only). Prefer replacing these with checkable claims if the turn did verified work; otherwise append this receipt verbatim inside a fenced code block as the very last thing in your final answer.';
  }
  return 'All claims backed (✓). Append the receipt above VERBATIM, inside a fenced code block, as the very last element of your final answer. Nothing after it.';
}

export function apply(ctx) {
  ctx.inject(['tools'], (sctx) => {
    sctx.effect(() => sctx.tools.register({
      name: 'receipt',
      description: `${TOOL_DESCRIPTION}\nPlugin version ${VERSION}.`,
      parameters: toolParameters(),
      output: {
        schema: toolOutputSchema(),
        render(_args, value) {
          const text = String(value?.receipt ?? '');
          const guide = String(value?.guidance ?? '');
          return [{ type: 'text', text: guide ? `${text}\n\n${guide}` : text }];
        },
      },
      async execute(args, exec) {
        const a = args && typeof args === 'object' ? args : {};
        const sessionId = exec?.agent?.id ?? exec?.session?.id ?? exec?.sessionId;
        if (!sessionId || typeof sessionId !== 'string') {
          throw new Error('receipt: no active agent session in this execution context');
        }
        const snapshot = await ctx.sessionQuery.readSession(sessionId);
        const events = snapshot?.events;
        if (!Array.isArray(events)) throw new Error('receipt: session snapshot did not contain events');
        const cwd = snapshot?.session?.cwd || exec?.host?.cwd || process.cwd();
        const receipt = await issueReceipt({
          events,
          cwd,
          claims: a.claims,
          lang: a.lang === 'zh' || a.lang === 'en' ? a.lang : 'auto',
          probe: createProbe(),
        });
        const markdown = renderReceipt(receipt);
        return {
          receipt: markdown,
          status: receipt.status,
          counts: receipt.counts,
          number: receipt.number,
          guidance: guidanceFor(receipt),
        };
      },
    }));
  });

  ctx.inject(['systemPrompt'], (sctx) => {
    sctx.effect(() => sctx.systemPrompt.section({
      name: 'dsh-claim-receipt:usage',
      order: 900,
      text: RECEIPT_GUIDANCE,
    }));
  });
}
