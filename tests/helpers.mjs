/** Shared synthetic session-event builders for unit tests. */
export const CWD = process.platform === 'win32' ? 'C:\\work\\proj' : '/work/proj';

let seq = 0;
export function resetSeq(n = 100) { seq = n; }

export function session(extra = {}) {
  return { type: 'session', id: 's-test', createdAt: '2026-01-01T00:00:00.000Z', cwd: CWD, ...extra };
}

export function ev(type, data, s = ++seq, time = s) {
  return { type, seq: s, time, data };
}

export function user(text, s = ++seq, turn = 1) {
  return ev('user/message', { id: `u-${s}`, role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' }, turn }, s);
}

export function turnStart(turn, s = ++seq) { return ev('turn/start', { turn }, s); }
export function turnEnd(turn, s = ++seq) { return ev('turn/end', { turn, reason: { kind: 'complete' } }, s); }

/** A command tool call + its result. */
export function command(callId, cmd, text = '', opts = {}) {
  const s = ++seq;
  const name = opts.name ?? 'win_bash';
  const isError = !!opts.isError;
  return [
    ev('tool/call', { turn: opts.turn ?? 1, step: 1, callId, name, arguments: JSON.stringify({ command: cmd }) }, s),
    ev('tool/result', {
      turn: opts.turn ?? 1,
      step: 1,
      message: { role: 'tool', toolCallId: callId, source: { kind: 'tool', callId }, content: [{ type: 'text', text }], isError },
      meta: opts.meta,
    }, s + 1),
  ];
}

/** A write/edit tool call + result. `path` is recorded in meta unless opts.meta given. */
export function writeCall(callId, tool, path, opts = {}) {
  const s = ++seq;
  const args = tool === 'edit' ? { path, old_string: 'a', new_string: 'b' } : { path, content: 'hello' };
  return [
    ev('tool/call', { turn: opts.turn ?? 1, step: 1, callId, name: tool, arguments: JSON.stringify(args) }, s),
    ev('tool/result', {
      turn: opts.turn ?? 1,
      step: 1,
      message: { role: 'tool', toolCallId: callId, source: { kind: 'tool', callId }, content: [{ type: 'text', text: opts.resultText ?? `Wrote ${path}` }], isError: !!opts.isError },
      meta: opts.meta ?? { path },
    }, s + 1),
  ];
}

/** An apply_patch call + result. result-paths are listed in the real tool's output format. */
export function patchCall(callId, files, opts = {}) {
  const s = ++seq;
  const hunks = files.map((f) => `*** Update File: ${f}\n@@\n-old\n+new`).join('\n');
  const input = `*** Begin Patch\n${hunks}\n*** End Patch`;
  const lines = files.map((f) => `M ${f}`).join('\n');
  return [
    ev('tool/call', { turn: opts.turn ?? 1, step: 1, callId, name: 'apply_patch', arguments: JSON.stringify({ input }) }, s),
    ev('tool/result', {
      turn: opts.turn ?? 1,
      step: 1,
      message: { role: 'tool', toolCallId: callId, source: { kind: 'tool', callId }, content: [{ type: 'text', text: opts.resultText ?? `Success. Updated the following files:\n${lines}` }] },
      meta: opts.meta ?? { diffs: [], stopped: false },
    }, s + 1),
  ];
}

/** Fake probe from a table: { absPathLowerOrExact: size } and URL → response/error. */
export function makeProbe(files = {}, urls = {}) {
  const norm = (p) => (process.platform === 'win32' ? String(p).toLowerCase() : String(p));
  const table = new Map(Object.entries(files).map(([k, v]) => [norm(k), v]));
  const fetched = [];
  return {
    statFile(abs) {
      const v = table.get(norm(abs));
      if (v == null) return { exists: false, size: 0, isDir: false };
      return { exists: true, size: v, isDir: false };
    },
    async fetchUrl(url) {
      fetched.push(url);
      const v = urls[url];
      if (v instanceof Error) return { error: v.message };
      if (typeof v === 'object' && v) return v;
      if (typeof v === 'number') return { status: v, ms: 42 };
      return { error: 'ENOTFOUND' };
    },
    fetched,
  };
}

export function at(cwd, rel) {
  // path.join without importing node:path (keeps fixture readable on both platforms)
  return cwd.endsWith('\\') || cwd.endsWith('/') ? `${cwd}${rel}` : `${cwd}${cwd.includes('\\') ? '\\' : '/'}${rel.replaceAll('/', cwd.includes('\\') ? '\\' : '/')}`;
}
