/**
 * dsh-claim-receipt · formatting
 * Pure, zero-dependency receipt renderer. The receipt is plain monospace text with a
 * single left border, wrapped by display width (CJK counts as two columns).
 */

const WIDTH = 46;
const PREFIX = '│  ';
const PREFIX_CONT = '│    ';

/** Approximate terminal column width of one code point. */
export function charWidth(cp) {
  if (cp === 0x200b || cp === 0x200d || cp === 0xfe0f) return 0;
  if (cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0;
  if (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0x303e) ||
    (cp >= 0x3041 && cp <= 0x33ff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xa000 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe4f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1faff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  ) return 2;
  return 1;
}

export function displayWidth(text) {
  let w = 0;
  for (const ch of String(text)) w += charWidth(ch.codePointAt(0));
  return w;
}

export function truncate(text, maxWidth) {
  const s = String(text).replace(/\s+/g, ' ').trim();
  if (displayWidth(s) <= maxWidth) return s;
  let out = '';
  let w = 0;
  for (const ch of s) {
    const cw = charWidth(ch.codePointAt(0));
    if (w + cw > maxWidth - 1) break;
    out += ch;
    w += cw;
  }
  return `${out.trimEnd()}…`;
}

/**
 * Greedy wrap by display width. Breaks at spaces when possible (so English words
 * and URLs stay intact), and falls back to character breaks for long CJK runs or
 * very long tokens. Never returns an empty array.
 */
export function wrap(text, maxWidth) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!s) return [''];
  const lines = [];
  let line = '';
  let w = 0;
  const feed = (token) => {
    const tw = displayWidth(token);
    if (w > 0 && w + 1 + tw <= maxWidth) {
      line += ' ' + token;
      w += 1 + tw;
      return;
    }
    if (w > 0) {
      lines.push(line);
      line = '';
      w = 0;
    }
    if (tw <= maxWidth) {
      line = token;
      w = tw;
      return;
    }
    // Token longer than a whole line: split by code point.
    let part = '';
    let pw = 0;
    for (const ch of token) {
      const cw = charWidth(ch.codePointAt(0));
      if (pw > 0 && pw + cw > maxWidth) {
        lines.push(part);
        part = '';
        pw = 0;
      }
      part += ch;
      pw += cw;
    }
    line = part;
    w = pw;
  };
  for (const token of s.split(' ')) feed(token);
  if (line) lines.push(line);
  return lines.length ? lines : [''];
}

function topLine(title) {
  const head = `╭─ ${title} `;
  const rem = WIDTH - displayWidth(head);
  return head + '─'.repeat(Math.max(0, rem));
}

function midLine(title = '') {
  const head = title ? `├─ ${title} ` : '├';
  const rem = WIDTH - displayWidth(head);
  return head + '─'.repeat(Math.max(0, rem));
}

function bottomLine() {
  return '╰' + '─'.repeat(WIDTH - 1);
}

function body(text, firstPrefix = PREFIX, contPrefix = PREFIX_CONT) {
  // Wrap once at the narrower (continuation) width so every produced line fits
  // with either prefix. The first line ends up a couple of columns shorter, which
  // is invisible and avoids width mismatch on wrapped continuation lines.
  const width = Math.min(WIDTH - displayWidth(firstPrefix), WIDTH - displayWidth(contPrefix));
  const lines = wrap(text, width);
  return lines.map((l, i) => (i === 0 ? firstPrefix : contPrefix) + l);
}

const STR = {
  zh: {
    title: 'CLAIM RECEIPT · 验收回执',
    turn: (t) => `第 ${t} 轮`,
    calls: (n) => `${n} 次调用`,
    ok: '有据',
    failed: '不符',
    missing: '未见凭据',
    note: '自述',
    backed: '全部有据',
    partial: '有未核实项',
    self: '仅自述',
    footer1: '凭据取自本会话工具记录，仅核对所列声明。',
    footer2: '✗ / ○ 不算完成；回执不是质量担保。',
    noteLine: (claim) => `自述：${claim}`,
  },
  en: {
    title: 'CLAIM RECEIPT',
    turn: (t) => `T${t}`,
    calls: (n) => `${n} calls`,
    ok: 'backed',
    failed: 'contradicted',
    missing: 'unproven',
    note: 'self-claim',
    backed: 'FULLY BACKED',
    partial: 'UNVERIFIED ITEMS',
    self: 'SELF-CLAIMS ONLY',
    footer1: "Evidence: this session's own tool record; only the listed claims are checked.",
    footer2: '○ / ✗ items are not backed; a receipt is not a guarantee of correctness.',
    noteLine: (claim) => `Self-claim: ${claim}`,
  },
};

const ICON = { ok: '✓', failed: '✗', missing: '○', note: '·' };

function formatUtc(now) {
  const iso = new Date(now).toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

/** Render a computed receipt object (see engine.js) to plain markdown text. */
export function renderReceipt(r) {
  const t = STR[r.lang] ?? STR.en;
  const { counts } = r;
  const lines = [];
  lines.push(topLine(t.title));
  lines.push('│');
  lines.push(`│  No. ${r.number}`);
  const when = formatUtc(r.generatedAt);
  const head = `${when} · ${t.turn(r.turn)}`;
  const calls = `· ${t.calls(r.toolCalls)}`;
  const meta = `${head} ${calls}`;
  if (displayWidth(meta) <= WIDTH - displayWidth(PREFIX_CONT)) {
    lines.push(...body(meta));
  } else {
    // Busy turns (3+ digit call counts) would orphan a fragment of the call
    // label; break deliberately: date + turn on one line, call count on the next.
    lines.push(...body(head));
    lines.push(...body(calls, PREFIX_CONT, PREFIX_CONT));
  }
  lines.push('│');

  const stamp = counts.failed > 0
    ? t.partial
    : counts.missing > 0
      ? t.partial
      : counts.ok > 0
        ? t.backed
        : t.self;
  lines.push(midLine(stamp));
  lines.push(...body(`✓ ${counts.ok} ${t.ok}   ✗ ${counts.failed} ${t.failed}   ○ ${counts.missing} ${t.missing}`));
  lines.push(...body(`· ${counts.note} ${t.note}`));
  lines.push('│');

  const order = { ok: 0, failed: 1, missing: 2, note: 3 };
  const items = [...r.items].sort((a, b) => order[a.status] - order[b.status]);
  for (const item of items) {
    if (item.status === 'note') {
      for (const l of wrap(t.noteLine(item.claim), WIDTH - displayWidth(PREFIX))) lines.push(PREFIX + l);
      continue;
    }
    lines.push(...body(`${ICON[item.status]} ${item.claim}`));
    for (const l of wrap(item.detail, WIDTH - displayWidth(PREFIX_CONT))) lines.push(PREFIX_CONT + l);
  }
  lines.push('│');
  lines.push(midLine());
  lines.push(...body(t.footer1));
  lines.push(...body(t.footer2));
  lines.push(bottomLine());
  return lines.join('\n');
}

export const RECEIPT_WIDTH = WIDTH;
