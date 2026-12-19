/**
 * dsh-claim-receipt · engine
 * Turns one assistant turn's own tool records into claim-by-claim evidence.
 * Pure with respect to its inputs: all disk/network access goes through `probe`.
 *
 *   events: SessionEvent[] from ctx.sessionQuery.readSession(id)  →  Receipt
 */
import { createHash } from 'node:crypto';
import path from 'node:path';
import { resolveTarget } from './probes.js';

export const VERSION = '0.1.0';
export const MAX_CLAIMS = 8;
export const CLAIM_KINDS = ['auto', 'tests', 'build', 'files', 'live', 'git', 'note'];

const COMMAND_TOOLS = new Set(['win_bash', 'bash', 'shell', 'terminal', 'run_command', 'exec', 'powershell', 'cmd']);
const ROW_TOOLS = new Set(['write', 'edit', 'apply_patch']);

/* ------------------------------------------------------------------ helpers */

export function parseArguments(raw) {
  if (raw && typeof raw === 'object') return raw;
  try {
    const v = JSON.parse(String(raw ?? ''));
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

function messageText(msg) {
  if (!msg) return '';
  if (typeof msg === 'string') return msg;
  if (typeof msg.content === 'string') return msg.content;
  if (Array.isArray(msg.content)) {
    return msg.content.map((b) => (b && typeof b.text === 'string' ? b.text : '')).join('\n');
  }
  return '';
}

function resultText(result) {
  if (!result) return '';
  return result.text ?? messageText(result.message) ?? '';
}

/** Exit code of a command tool result: `[exit code: N]` trailer wins, else isError → 1. */
export function commandExit(result) {
  if (!result) return null;
  const text = resultText(result);
  let last = null;
  for (const m of text.matchAll(/\[exit code: (-?\d+)\]/g)) last = m;
  if (last) return Number(last[1]);
  return result.isError ? 1 : 0;
}

export function inferKind(text) {
  const s = String(text ?? '');
  if (/https?:\/\//i.test(s)) return 'live';
  if (/(测试|用例|\btests?\b|\bspecs?\b|\bpytest\b|\bvitest\b|\bjest\b)/i.test(s) || /\bchecks?\b.*\bpass(?:ed|ing)?\b/i.test(s)) return 'tests';
  if (/(构建|编译|打包|\bbuild\b|\bcompil(?:e|ed|es|ing)\b|\bbundle\b)/i.test(s)) return 'build';
  if (/(提交|推送|\bcommit(?:ted)?\b|\bpush(?:ed)?\b|\btagged?\b|\bmerge[d]?\b|\bmerged\b)/i.test(s)) return 'git';
  if (/(文件|写入|写了|创建|保存|落盘|目录|\bfiles?\b|\bwrote\b|\bwritten\b|\bcreat(?:e|ed)\b|\bsaved\b)/i.test(s)) return 'files';
  return 'note';
}

const TEST_RE = /(?:^|[\s;&|(])(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test(?::[\w.:-]+)?\s*(?:$|[;&|)]|\s)|\b(?:node\s+--test|vitest|jest|pytest|python[0-9.]*\s+-m\s+pytest|cargo\s+test|go\s+test|dotnet\s+test|playwright\s+test|mocha|ava|tap)\b/i;
const BUILD_RE = /(?:^|[\s;&|(])(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?build(?::[\w.:-]+)?\s*(?:$|[;&|)]|\s)|\b(?:vite\s+build|tsc(?=\s|$)|cargo\s+build|go\s+build|dotnet\s+build|cmake\s+--build|gradle\s+build|mvn\s+(?:package|verify)|make)\b/i;
const GIT_RE = /\bgit\s+(?:commit|push|tag|merge|rebase|cherry-pick)\b/i;

export function isTestCommand(cmd) { return TEST_RE.test(String(cmd || '')); }
export function isBuildCommand(cmd) { return BUILD_RE.test(String(cmd || '')); }
export function isGitCommand(cmd) { return GIT_RE.test(String(cmd || '')); }

export function passedCount(text) {
  const s = String(text ?? '');
  const pats = [
    /\bpass\s+(\d+)\b/i,
    /\b(\d+)\s+(?:tests?\s+|checks?\s+)?(?:passed|passing)\b/i,
    /(\d+)\s*(?:项|个)?(?:测试|用例)?(?:全部)?通过/,
    /\b(\d+)\s*\/\s*\d+\s*(?:passed|通过)\b/i,
  ];
  for (const p of pats) {
    const m = s.match(p);
    if (m) return Number(m[1]);
  }
  return null;
}

function fmtBytes(n) {
  const v = Number(n) || 0;
  if (v < 1024) return `${v} B`;
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
  return `${(v / 1048576).toFixed(1)} MB`;
}

function keyOf(abs) {
  const n = path.normalize(abs);
  return process.platform === 'win32' ? n.toLowerCase() : n;
}

function shortPath(cwd, target) {
  let shown = String(target);
  if (cwd && path.isAbsolute(shown)) {
    const rel = path.relative(cwd, shown);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) shown = rel;
  }
  return shown.replace(/\\/g, '/');
}

function truncateMiddle(s, max = 44) {
  const str = String(s);
  if (str.length <= max) return str;
  return `${str.slice(0, 22)}…${str.slice(-18)}`;
}

/* ------------------------------------------------------------- turn slicing */

/**
 * Pick the turn to receipt. Default: the latest `turn/start` (in-progress or last).
 * Events before that marker — earlier turns, inherited history — are never consulted.
 */
export function selectTurn(events, wantedTurn) {
  const list = Array.isArray(events) ? events : [];
  let startIdx = -1;
  if (Number.isInteger(wantedTurn)) {
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i]?.type === 'turn/start' && list[i]?.data?.turn === wantedTurn) { startIdx = i; break; }
    }
  } else {
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i]?.type === 'turn/start') { startIdx = i; break; }
    }
  }
  if (startIdx >= 0) {
    const start = list[startIdx];
    const turn = start.data?.turn ?? null;
    let endIdx = -1;
    for (let i = list.length - 1; i > startIdx; i--) {
      if (list[i]?.type === 'turn/end' && list[i]?.data?.turn === turn) { endIdx = i; break; }
    }
    return {
      turn,
      startSeq: start.seq ?? null,
      endSeq: endIdx >= 0 ? list[endIdx].seq ?? null : null,
      events: list.slice(startIdx + 1, endIdx >= 0 ? endIdx : list.length),
    };
  }
  // Fallback for synthetic logs without turn markers: after the last user message.
  let userIdx = -1;
  for (let i = list.length - 1; i >= 0; i--) {
    const e = list[i];
    if (e?.type === 'user/message' && (e.data?.role === 'user' || Array.isArray(e.data?.content))) { userIdx = i; break; }
  }
  const slice = list.slice(userIdx + 1);
  let maxTurn = 0;
  for (const e of slice) if (Number.isInteger(e?.data?.turn)) maxTurn = Math.max(maxTurn, e.data.turn);
  return { turn: maxTurn, startSeq: userIdx >= 0 ? list[userIdx].seq ?? null : null, endSeq: null, events: slice };
}

/** Detect zh/en from the latest user message in the snapshot. */
export function detectLang(events, explicit) {
  if (explicit === 'zh' || explicit === 'en') return explicit;
  const list = Array.isArray(events) ? events : [];
  for (let i = list.length - 1; i >= 0; i--) {
    const e = list[i];
    if (e?.type !== 'user/message') continue;
    const d = e.data ?? {};
    if (d.role && d.role !== 'user') continue;
    // Harness reminders (time-context snapshots, system reminders …) are stored as
    // role "user" events too; only the human's own message decides the language.
    const sourceKind = d.source && d.source.kind;
    if (sourceKind && sourceKind !== 'user') continue;
    const text = typeof d === 'string' ? d : messageText(d);
    if (!text.trim()) continue;
    return /[\u3400-\u9fff]/.test(text) ? 'zh' : 'en';
  }
  return 'en';
}

/* ------------------------------------------------------------- group records */

function groupRecords(events) {
  const calls = new Map();
  const order = [];
  for (const e of events) {
    if (!e || typeof e !== 'object') continue;
    if (e.type === 'tool/call' && e.data?.callId) {
      const call = {
        callId: e.data.callId,
        name: String(e.data.name ?? ''),
        args: parseArguments(e.data.arguments),
        rawArgs: e.data.arguments,
        seq: e.seq ?? null,
        turn: e.data.turn ?? null,
        step: e.data.step ?? null,
        result: null,
      };
      calls.set(call.callId, call);
      order.push(call.callId);
    } else if (e.type === 'tool/result' && e.data?.message?.toolCallId) {
      const call = calls.get(e.data.message.toolCallId);
      if (!call) continue;
      const msg = e.data.message;
      call.result = {
        seq: e.seq ?? null,
        text: messageText(msg),
        isError: !!(msg.isError ?? e.data.isError),
        meta: msg.meta ?? e.data.meta ?? {},
        error: e.data.error ?? msg.error ?? null,
        message: msg,
      };
    }
  }
  return { calls, order };
}

function writtenFileList(cwd, records) {
  const written = new Map();
  for (const id of records.order) {
    const call = records.calls.get(id);
    if (!call || !ROW_TOOLS.has(call.name) || !call.result || call.result.isError) continue;
    const meta = call.result.meta ?? {};
    const raw = [];
    if (typeof meta.path === 'string') raw.push(meta.path);
    if (Array.isArray(meta.diffs)) {
      for (const d of meta.diffs) if (typeof d?.path === 'string') raw.push(d.path);
    }
    if (call.name === 'apply_patch') {
      const patch = typeof call.args?.input === 'string' ? call.args.input : (typeof call.rawArgs === 'string' ? call.rawArgs : '');
      for (const m of patch.matchAll(/^\*\*\* (?:Add|Update) File: (.+)$/gm)) raw.push(m[1].trim());
      for (const m of call.result.text.matchAll(/^\s*[AM]\s+(.+?)\s*$/gm)) raw.push(m[1].trim());
    }
    if (!raw.length && typeof call.args?.path === 'string') raw.push(call.args.path);
    for (const p of raw) {
      if (!p || typeof p !== 'string') continue;
      const abs = path.isAbsolute(p) ? path.normalize(p) : path.resolve(cwd, p);
      written.set(keyOf(abs), { abs, seq: call.seq });
    }
  }
  return written;
}

/* --------------------------------------------------------------- check kinds */

const TXT = {
  zh: {
    noCommand: (what) => `本轮没有找到${what}命令`,
    testFail: (cmd, code) => `${cmd} · exit ${code}`,
    testOk: (cmd, count, code) => `${cmd} · ${count != null ? `${count} passed · ` : ''}exit ${code}`,
    buildOk: (cmd, code) => `${cmd} · exit ${code}`,
    buildFail: (cmd, code) => `${cmd} · exit ${code}`,
    gitOk: (cmd, code, hash) => `${cmd} · exit ${code}${hash ? ` · ${hash}` : ''}`,
    gitFail: (cmd, code) => `${cmd} · exit ${code}`,
    gitNone: '本轮没有找到 commit / push / tag 等 git 命令',
    filesNone: '本轮没有写入任何文件',
    filesGone: (n) => `本轮写入的 ${n} 个文件未全部留在磁盘上`,
    filesDefault: (n, bytes) => `本轮写入 ${n} 个文件 · 合计 ${bytes} · 磁盘上均存在`,
    fileGone: (name) => `${name} 在磁盘上不存在`,
    fileNotWritten: (name) => `${name} 存在，但本轮没有写入记录`,
    fileOk: (name, bytes) => `${name} · ${bytes} · 本轮写入且磁盘上存在`,
    urlNone: '没有可核验的 URL',
    urlOk: (url, status, ms) => `${url} · HTTP ${status} · ${ms} ms`,
    urlBad: (url, status) => `${url} · HTTP ${status}（非 2xx/3xx）`,
    urlErr: (url, why) => `${url} · 无法访问（${why}）`,
    testsWord: '测试',
    buildWord: '构建',
  },
  en: {
    noCommand: (what) => `No ${what} command found in this turn`,
    testFail: (cmd, code) => `${cmd} · exit ${code}`,
    testOk: (cmd, count, code) => `${cmd} · ${count != null ? `${count} passed · ` : ''}exit ${code}`,
    buildOk: (cmd, code) => `${cmd} · exit ${code}`,
    buildFail: (cmd, code) => `${cmd} · exit ${code}`,
    gitOk: (cmd, code, hash) => `${cmd} · exit ${code}${hash ? ` · ${hash}` : ''}`,
    gitFail: (cmd, code) => `${cmd} · exit ${code}`,
    gitNone: 'No commit / push / tag command found in this turn',
    filesNone: 'No file was written in this turn',
    filesGone: (n) => `Not all of this turn's ${n} written files exist on disk`,
    filesDefault: (n, bytes) => `${n} file(s) written this turn · ${bytes} total · all present on disk`,
    fileGone: (name) => `${name} does not exist on disk`,
    fileNotWritten: (name) => `${name} exists, but was not written in this turn`,
    fileOk: (name, bytes) => `${name} · ${bytes} · written this turn, present on disk`,
    urlNone: 'No URL available to check',
    urlOk: (url, status, ms) => `${url} · HTTP ${status} · ${ms} ms`,
    urlBad: (url, status) => `${url} · HTTP ${status} (not 2xx/3xx)`,
    urlErr: (url, why) => `${url} · unreachable (${why})`,
    testsWord: 'test',
    buildWord: 'build',
  },
};

function commandCandidates(records, predicate) {
  const out = [];
  for (const id of records.order) {
    const call = records.calls.get(id);
    if (!call || call.name === 'receipt') continue;
    const isCmd = COMMAND_TOOLS.has(call.name) || (typeof call.args?.command === 'string' && !ROW_TOOLS.has(call.name));
    if (!isCmd) continue;
    const cmd = typeof call.args?.command === 'string' ? call.args.command : (typeof call.args?.cmd === 'string' ? call.args.cmd : '');
    if (!cmd || !predicate(cmd)) continue;
    out.push({ call, cmd });
  }
  return out;
}

function cmdLabel(cmd) {
  // Drop leading `cd <dir> &&` hops so the evidence line names the check itself.
  const s = String(cmd)
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:cd\s+(?:"[^"]*"|'[^']*'|[^\s&;|]+)\s*(?:&&|;)\s*)+/, '');
  return s.slice(0, 60);
}

function checkExitKind(kind, records, t) {
  const predicate = kind === 'tests' ? isTestCommand : kind === 'build' ? isBuildCommand : isGitCommand;
  const list = commandCandidates(records, predicate);
  const usable = list.filter((x) => x.call.result);
  if (!usable.length) {
    return { status: 'missing', detail: kind === 'git' ? t.gitNone : t.noCommand(kind === 'tests' ? t.testsWord : t.buildWord), refs: list.length ? [list[list.length - 1].call.seq] : [] };
  }
  const last = usable[usable.length - 1];
  const code = commandExit(last.call.result);
  const cmd = cmdLabel(last.cmd);
  const text = resultText(last.call.result);
  const refs = [last.call.seq];
  if (kind === 'git') {
    if (code === 0) {
      let hash = null;
      const m = text.match(/\[[\w./-]+ ([0-9a-f]{7,40})\]/i) || text.match(/\b[0-9a-f]{7,40}\.\.([0-9a-f]{7,40})\b/);
      if (m) hash = m[1].slice(0, 8);
      return { status: 'ok', detail: t.gitOk(cmd, code, hash), refs };
    }
    return { status: 'failed', detail: t.gitFail(cmd, code), refs };
  }
  if (kind === 'tests') {
    const count = passedCount(text);
    if (code === 0) return { status: 'ok', detail: t.testOk(cmd, count, code), refs };
    return { status: 'failed', detail: t.testFail(cmd, code), refs };
  }
  if (code === 0) return { status: 'ok', detail: t.buildOk(cmd, code), refs };
  return { status: 'failed', detail: t.buildFail(cmd, code), refs };
}

function checkFiles(claim, ctx) {
  const { cwd, records, written, probe, t, lang } = ctx;
  const explicit = Array.isArray(claim.targets) ? claim.targets.filter((x) => typeof x === 'string' && x.trim()) : [];
  if (!explicit.length) {
    if (!written.size) return { status: 'missing', detail: t.filesNone, refs: [] };
    let bytes = 0;
    let gone = 0;
    const refs = [];
    for (const w of written.values()) {
      const st = probe?.statFile ? probe.statFile(w.abs) : { exists: false, size: 0 };
      if (!st.exists) gone++;
      else bytes += st.size || 0;
      if (w.seq != null) refs.push(w.seq);
    }
    if (gone > 0) return { status: 'failed', detail: t.filesGone(written.size), refs };
    return { status: 'ok', detail: t.filesDefault(written.size, fmtBytes(bytes)), refs };
  }
  let failed = false;
  let missing = false;
  const details = [];
  const refs = [];
  for (const target of explicit.slice(0, 8)) {
    const abs = resolveTarget(cwd, target);
    if (!abs) continue;
    const writtenEntry = written.get(keyOf(abs));
    const st = probe?.statFile ? probe.statFile(abs) : { exists: false, size: 0 };
    const shown = shortPath(cwd, abs);
    if (writtenEntry?.seq != null && !refs.includes(writtenEntry.seq)) refs.push(writtenEntry.seq);
    if (!st.exists) { failed = true; details.push(t.fileGone(shown)); }
    else if (!writtenEntry) { missing = true; details.push(t.fileNotWritten(shown)); }
    else details.push(t.fileOk(shown, fmtBytes(st.size)));
  }
  // A space after the full-width semicolon keeps each following file name a
  // whole token for the receipt wrapper (so it never splits "DETAIL.md").
  const sep = lang === 'zh' ? '； ' : '; ';
  if (failed) return { status: 'failed', detail: details.join(sep), refs };
  if (missing) return { status: 'missing', detail: details.join(sep), refs };
  return { status: 'ok', detail: details.join(sep), refs };
}

async function checkLive(claim, ctx) {
  const { probe, t, lang } = ctx;
  let urls = (Array.isArray(claim.targets) ? claim.targets : []).filter((u) => /^https?:\/\//i.test(String(u).trim())).map((u) => String(u).trim());
  if (!urls.length) {
    urls = Array.from(String(claim.text).matchAll(/https?:\/\/[^\s<>"'`，。；、）)】]+/gi)).map((m) => m[0].replace(/[.,;:!?]+$/, ''));
  }
  urls = [...new Set(urls)].slice(0, 4);
  if (!urls.length) return { status: 'missing', detail: t.urlNone, refs: [], pending: false };
  const results = await Promise.all(urls.map(async (u) => {
    if (!probe?.fetchUrl) return { error: 'probe unavailable' };
    try { return await probe.fetchUrl(u); } catch (err) { return { error: String(err?.message || err) }; }
  }));
  let failed = false;
  let missing = false;
  const details = [];
  results.forEach((r, i) => {
    const url = truncateMiddle(urls[i], 44);
    if (r?.error) { missing = true; details.push(t.urlErr(url, r.error)); return; }
    const status = Number(r?.status ?? 0);
    const ms = Math.round(Number(r?.ms ?? 0));
    if (status >= 200 && status < 400) details.push(t.urlOk(url, status, ms));
    else { failed = true; details.push(t.urlBad(url, status)); }
  });
  const detail = details.join(lang === 'zh' ? '； ' : '; ');
  return { status: failed ? 'failed' : missing ? 'missing' : 'ok', detail, refs: [] };
}

/* ------------------------------------------------------------------ validate */

export function normalizeClaims(rawClaims) {
  if (!Array.isArray(rawClaims)) throw new Error('receipt: `claims` must be an array');
  if (rawClaims.length < 1) throw new Error('receipt: provide at least one claim');
  if (rawClaims.length > MAX_CLAIMS) throw new Error(`receipt: at most ${MAX_CLAIMS} claims per receipt`);
  return rawClaims.map((raw, i) => {
    const c = raw && typeof raw === 'object' ? raw : {};
    const text = String(c.text ?? '').replace(/\s+/g, ' ').trim();
    if (!text) throw new Error(`receipt: claims[${i}].text is empty`);
    if (text.length > 300) throw new Error(`receipt: claims[${i}].text is longer than 300 characters`);
    const kind = CLAIM_KINDS.includes(c.kind) ? c.kind : 'auto';
    const targets = Array.isArray(c.targets) ? c.targets.filter((v) => typeof v === 'string' && v.trim()).map((v) => v.trim()).slice(0, 8) : [];
    return { text, kind, targets };
  });
}

/* ------------------------------------------------------------------- analyze */

export async function issueReceipt({ events, cwd = process.cwd(), claims, lang = 'auto', now = Date.now(), turn, probe = null }) {
  const normalizedClaims = normalizeClaims(claims);
  const slice = selectTurn(events, turn);
  const records = groupRecords(slice.events);
  const written = writtenFileList(cwd, records);
  const resolvedLang = detectLang(events, lang);
  const t = TXT[resolvedLang] ?? TXT.en;

  const toolCalls = records.order.reduce((n, id) => {
    const c = records.calls.get(id);
    return n + (c && c.name !== 'receipt' ? 1 : 0);
  }, 0);

  const ctx = { cwd, records, written, probe, t, lang: resolvedLang };
  const items = [];
  for (const claim of normalizedClaims) {
    const kind = claim.kind === 'auto' ? inferKind(claim.text) : claim.kind;
    let r;
    if (kind === 'note') r = { status: 'note', detail: claim.text, refs: [] };
    else if (kind === 'tests' || kind === 'build' || kind === 'git') r = checkExitKind(kind, records, t);
    else if (kind === 'files') r = checkFiles(claim, ctx);
    else if (kind === 'live') r = await checkLive(claim, ctx);
    else r = { status: 'note', detail: claim.text, refs: [] };
    items.push({ claim: claim.text, kind, status: r.status, detail: r.detail, evidenceSeqs: r.refs.filter((s) => s != null) });
  }

  const counts = { ok: 0, failed: 0, missing: 0, note: 0 };
  for (const it of items) counts[it.status] += 1;
  const status = counts.failed > 0 || counts.missing > 0 ? 'unbacked' : counts.ok > 0 ? 'backed' : 'self';
  const canonical = JSON.stringify({ turn: slice.turn, lang: resolvedLang, items: items.map(({ claim, kind, status: s, detail }) => ({ claim, kind, status: s, detail })) });
  const hash = createHash('sha256').update(canonical).digest('hex').slice(0, 8).toUpperCase();
  const generatedAt = new Date(now).toISOString();
  const number = `${generatedAt.slice(0, 10).replace(/-/g, '')}-${hash}`;

  return {
    version: VERSION,
    lang: resolvedLang,
    number,
    hash,
    generatedAt,
    turn: slice.turn ?? 0,
    range: { startSeq: slice.startSeq, endSeq: slice.endSeq },
    toolCalls,
    status,
    counts,
    items,
  };
}
