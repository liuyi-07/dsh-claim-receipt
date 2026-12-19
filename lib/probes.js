/**
 * dsh-claim-receipt · probes
 * Side-effect boundary: everything that touches the disk or the network lives here.
 * engine.js receives these through `probe`, which keeps the verifier unit-testable.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Expand `~` and resolve against the session working directory. */
export function resolveTarget(cwd, target) {
  let p = String(target ?? '').trim();
  if (!p) return null;
  if (p === '~') p = os.homedir();
  else if (p.startsWith('~/') || p.startsWith('~\\')) p = path.join(os.homedir(), p.slice(2));
  return path.resolve(cwd || process.cwd(), p);
}

/** Synchronous disk probe: { exists, size, isDir }. */
export function statFile(absPath) {
  try {
    const st = fs.statSync(absPath);
    return { exists: true, size: st.isFile() ? st.size : 0, isDir: st.isDirectory() };
  } catch {
    return { exists: false, size: 0, isDir: false };
  }
}

/**
 * Live HTTP probe. Resolves with { status, ms, finalUrl } or { error } — never throws.
 * The body is cancelled immediately: a receipt checks reachability, not content.
 */
export async function fetchUrl(url, { timeoutMs = 8000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const started = performance.now();
  try {
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: ctrl.signal,
      headers: { 'user-agent': 'dsh-claim-receipt/0.1 (+https://github.com/liuyi-07/dsh-claim-receipt)', accept: '*/*' },
    });
    try { await res.body?.cancel?.(); } catch { /* body already closed */ }
    return { status: res.status, ms: Math.round(performance.now() - started), finalUrl: res.url || url };
  } catch (err) {
    const code = ctrl.signal.aborted
      ? 'timeout'
      : err?.cause?.code || err?.code || err?.name || 'network error';
    return { error: String(code) };
  } finally {
    clearTimeout(timer);
  }
}

export function createProbe() {
  return { statFile, fetchUrl };
}
