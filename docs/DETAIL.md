# Claim Receipt — design & internals

This document is for people who want to audit or extend the plugin. The user-facing overview is in the [README](../README.md).

## Data flow

```text
final answer is being composed
        │
        ▼
agent calls receipt({ claims, lang? })  ← claim text comes from the agent
        │
        ▼
index.js: sessionQuery.readSession(exec.agent.id)
        │   SessionLogSnapshot { session, events, inheritedEventCount }
        ▼
engine.js: selectTurn(events)  →  slice of the latest turn only
        │
        ├─ collect tool/call + tool/result pairs (this turn, never the receipt call itself)
        ├─ for each claim: infer kind → parse args → look for the matching record
        ├─ tests/build/git: read recorded exit code (no re-run)
        ├─ files: recorded write/edit/apply_patch  +  probe.statFile()
        └─ live: probe.fetchUrl()  (real GET, status only)
        │
        ▼
items[{ claim, kind, status, detail, evidenceSeqs }] + counts + status + number
        │
        ▼
format.js: renderReceipt()  → monospace receipt (display-width wrapped)
        │
        ▼
tool output.render(): receipt + guidanceFor() text  → agent appends receipt verbatim
```

`lib/engine.js`, `lib/format.js` and the claim part of `lib/probes.js` are pure / injectable: tests pass synthetic events and a fake probe. Only `index.js` talks to the host.

## Host contract (DSH 0.3.0-rc.4)

- Entry: `export function apply(ctx, config)` plus `export const name = 'dsh-claim-receipt'` and `inject = ['tools', 'systemPrompt', 'sessionQuery']`.
- Tool registration inside `ctx.inject(['tools'], sctx => { sctx.effect(() => sctx.tools.register({...})) })`:
  `{ name: 'receipt', description, parameters (JSON Schema), output: { schema, render(args, value) → [{type:'text', text}] }, execute(args, exec) }`.
- `exec.agent.id` is the active session id. `ctx.sessionQuery.readSession(id)` resolves to a snapshot with `{ session: { id, cwd, … }, events, inheritedEventCount }`.
- System prompt: `ctx.inject(['systemPrompt'], sctx => { sctx.effect(() => sctx.systemPrompt.section({ name: 'dsh-claim-receipt:usage', order: 900, text: RECEIPT_GUIDANCE })) })`.
- The guidance asks the agent to (1) call `receipt` after verifying and before the final answer with 1–5 checkable claims, (2) fix ○/✗ items and call again rather than presenting them as done, (3) append only the final receipt **verbatim in a fenced code block as the last thing in the answer**, (4) skip the tool for pure conversation.

### Session event shapes consumed

Events are read defensively (`?.`), and unknown types are ignored.

| Event `type` | Fields used |
| --- | --- |
| `turn/start` | `data.turn`; latest marker starts the slice |
| `turn/end` | `data.turn`; matching end bounds the slice |
| `tool/call` | `data.callId`, `data.name`, `data.arguments` (JSON string), `data.turn` |
| `tool/result` | `data.message.toolCallId` (fallback `data.callId`), `data.message.content[].text`, `data.message.isError`, `data.meta` |
| `user/message` | `data.content[].text` for `zh`/`en` auto-detection; last user message before the latest turn if markers are absent |
| session header | `cwd` (from `snapshot.session.cwd`, fallback `exec.host.cwd`, `process.cwd()`) |

Result text blocks with non-text content are skipped. Call/result pairing is by `callId`; an unmatched call is kept only for counting.

## Turn slicing

`selectTurn(events, wantedTurn?)` scans backwards for the latest `turn/start` (or for `turn/start` with `data.turn === wantedTurn`). The slice is the events strictly after that marker up to the matching `turn/end` (exclusive), or to the end while the turn is still running. Earlier turns and `inheritedEventCount` history are never consulted. If a synthetic log has no turn markers at all, the fallback is everything after the last `user/message`.

This is the single most important rule: **a fresh turn starts with zero evidence.** Re-running the check, or calling `receipt` again with corrected claims, adds records inside the same turn as tool calls (the receipt tool's own call/result is excluded from counting).

## Claim checks

`normalizeClaims` enforces 1–8 claims, each `text` 1–300 chars (whitespace collapsed), optional `kind` from `auto | tests | build | files | live | git | note`, and up to a bounded `targets` list of non-empty strings. Unknown kinds fall back to `auto`.

### auto inference

`inferKind(text)` checks keyword families in a fixed order and returns the first that matches:

1. `live` — text contains `http://` or `https://`;
2. `tests` — `测试`, `用例`, `test(s)`, `spec(s)`, `pytest`, `vitest`, `jest`, or `check(s) … pass(ed|ing)`;
3. `build` — `构建`, `编译`, `打包`, `build`, `compile(d|s|ing)`, `bundle`;
4. `git` — `提交`, `推送`, `commit(ted)`, `push(ed)`, `tag(ged)`, `merge(d)`;
5. `files` — `文件`, `写入`, `写了`, `创建`, `保存`, `落盘`, `目录`, `file(s)`, `wrote`, `written`, `create(d)`, `saved`;
6. otherwise `note`.

There is no separate "subjective wording" table: an opinion such as "the sign-in flow feels great" simply contains no keyword family above and lands in `note` — unless the text happens to contain a keyword like "test" or "文件", in which case pass an explicit `kind: 'note'`. Explicit `kind` always wins. A `note` never becomes evidence.

### tests / build

A tool call counts as a command when its name is in `COMMAND_TOOLS` (`win_bash`, `bash`, `shell`, `terminal`, `run_command`, `exec`, `powershell`, `cmd`) **or** it is not one of the row tools and its arguments carry a string `command`. The command string is `args.command`, else `args.cmd`. The `receipt` tool itself is always excluded.

`checkExitKind` takes the **last** such call that matches the kind's regex and has a recorded result:

- tests (`TEST_RE`): `npm|pnpm|yarn|bun [run] test` (and `test:<script>`), `node --test`, `vitest`, `jest`, `pytest`, `python -m pytest`, `cargo test`, `go test`, `dotnet test`, `playwright test`, `mocha`, `ava`, `tap`.
- build (`BUILD_RE`): `npm|pnpm|yarn|bun [run] build` (and `build:<script>`), `vite build`, `tsc`, `cargo build`, `go build`, `dotnet build`, `cmake --build`, `gradle build`, `mvn package|verify`, `make`.
- git (`GIT_RE`): `git commit`, `git push`, `git tag`, `git merge`, `git rebase`, `git cherry-pick`. Read-only git commands are never matched by the regex.

`rspec`, `phpunit`, `mvn test`, `gradle test`, `webpack`, `rollup`, `esbuild`, `docker build`, `next build` etc. are **not** covered; a claim about them should use `kind: 'note'` unless the command also matches one of the regexes above (e.g. `tsc && vitest` matches both).

Exit code: the **last** `[exit code: N]` in the result text wins when present (DSH's bash tools append it only on non-zero exits); otherwise `isError` → 1; otherwise **0** (many DSH command tools omit any trailer on success). A failing kind produces detail `<cmd> · exit N` and status `failed`. For a successful `tests` command the detail is `<cmd> · [N passed · ]exit 0`; other successful kinds are `<cmd> · exit 0` (git may append ` · <short-hash>`).

Test counts are display-only: `passedCount` matches, in order, `pass N`, `N (tests|checks) passed|passing`, `N 项测试通过`, and `N/M passed`. It never overrides the exit code, and a count is absent from a failing line.

### files

Collect this turn's successful (not `isError`) calls among exactly `write`, `edit`, `apply_patch`. Paths come from, in order:

1. `result.meta.path`;
2. `result.meta.diffs[].path` (string or object) when present;
3. for `apply_patch` only: `*** Add File:` / `*** Update File:` lines in the patch argument, plus result text lines like `A path` / `M path` (delete-only patches are not counted);
4. when still empty and the call is not `apply_patch`: a string `args.path`.

Paths are resolved against `cwd`. For a claim with `targets` (at most 8 are checked), every target is checked on disk: a missing file is ✗ (`does not exist on disk`) **even if it was written this turn**; a file that exists but is absent from the written set is ○ (`exists, but was not written in this turn`); otherwise ✓ with `name · 5.0 KB · written this turn, present on disk`. Without targets, all files written this turn are checked (`N file(s) written this turn · total · all present on disk`); none → ○; any vanished → ✗.

### git

Last command in this turn matching `GIT_RE`: `git commit`, `git push`, `git tag`, `git merge`, `git rebase`, `git cherry-pick`. Read-only commands (`status`, `diff`, `log`, `show`, `remote`, `branch`) and other state-changing commands (`reset`, `pull`, `fetch`, `checkout -b`) are never evidence. Exit code rules are the same as tests/build. A successful line may append a short commit hash when the result text contains `[branch abc1234]` or `a..b`; detail: `<command> · exit 0`.

### live

URLs = `claim.targets` entries starting with `http(s)://`; when that yields none, URLs are extracted from the claim text (`https?://…`, trailing punctuation stripped), de-duplicated, **maximum 4 URLs per receipt**. Each URL is probed concurrently: `probe.fetchUrl(url)` performs a real `fetch(url, { method: 'GET', redirect: 'follow', signal: AbortSignal.timeout(8000), headers: { …, accept: '*/*' } })` and cancels/discards the body once headers arrive; returns `{ status, ms }` or `{ error }`. 2xx/3xx → ✓ (`url · HTTP 200 · 42 ms`); other status → ✗ (`HTTP 404 (not 2xx/3xx)`); timeout/abort/network error → ○ (`unreachable (<error>)`). Mixed results: any hard failure → ✗; else any missing → ○; else ✓. No URL → ○. URLs are shown middle-truncated to 44 characters.

### note

No check. `detail = claim.text`, status `note`.

## Verdicts & counts

Item status ∈ `ok | failed | missing | note` (display ✓ ✗ ○ ·). `counts = {ok, failed, missing, note}`. Receipt `status`: any `failed` or `missing` → `unbacked`; else any `ok` → `backed`; else `self`.

Stamp: `unbacked` → "有未核实项 / UNVERIFIED ITEMS"; `backed` → "全部有据 / FULLY BACKED"; `self` → "仅自述 / SELF-CLAIMS ONLY".

Fingerprint: `sha256(JSON.stringify({turn, lang, items:[{claim, kind, status, detail}]}))`, first 8 hex uppercase; `number = YYYYMMDD-<hash>` using the UTC date of `generatedAt`. It is deterministic for identical verdicts and language, and is **not** a signature — see README.

## Rendering

`format.js` is dependency-free. Width is 46 display columns; `charWidth` treats CJK, full-width forms, Hangul and emoji as 2 columns. `wrap(text, maxWidth)` is greedy:

- collapse whitespace and split on spaces; whole tokens move to the next line if they fit there (keeps English words and short URLs intact);
- a token wider than a full line is split by code point;
- the same wrap width (the narrower continuation width) is used for first and later lines, so every produced line fits with either prefix.

Layout: top border with bilingual title, blank row, `No.`, date/turn/calls meta, stamp mid-rule, counts row, self-claim count row, one block per item sorted ok → failed → missing → note (claim line `✓/✗/○ claim`, indented detail line; notes as `自述：…`), closing rule, two-line evidence/limits footer. All 46 columns wide.

## Plugin wiring & runtime behaviour

`index.js` exports `apply(ctx)`, `name`, `inject`, `RECEIPT_GUIDANCE` and `guidanceFor`. Errors thrown from `execute` are tool errors (shown to the model): missing session id, missing snapshot events, invalid claims, probe infrastructure not initialized. Each execute call is one snapshot read + optional probes; bounded to 8 claims, 4 live URLs and a ~8 s per-URL timeout. No state is kept between calls, no files written, no configuration options in 0.1.0.

`package.json`: `main: index.js`, `exports` for root/locale/icon, `files` whitelist, `dsh.bundle.patch: ./cordis.patch.yml` (inserts the `dsh-claim-receipt` row). `engines.dsh: ^0.3.0-rc.4`. `private: true` — the name `dsh-claim-receipt` on npm is unrelated; install from the clone/folder or GitHub.

## Security & limitation notes

- The plugin never executes commands. Command strings are parsed only; results come from the session log the host recorded.
- `files` uses `fs.stat`; it does not open, read or upload file contents.
- `live` fetches agent-supplied URLs (SSRF surface: localhost/LAN GETs possible; status code only, body discarded, http(s) only). Documented in the README.
- No network besides those probes; no telemetry; zero dependencies.
- Exit code 0 is not correctness; count parsing is best-effort; command-name matching is a finite curated list; the fingerprint is not tamper-proof; claims themselves are chosen by the agent. The receipt lists exactly what was checked and verdict counts so overclaiming stays visible.

## Tests

`npm test` runs `node --test` over 31 tests in `tests/`:

- `engine.test.mjs` (17): happy path, determinism, all verdicts, auto inference, exit code rules, count parsing, apply_patch path extraction, file checks (existing, missing, vanished), git matching, live probes, turn slicing, language detection (incl. ignoring harness `time-context` reminders stored as user messages), `cd … &&` stripping in evidence labels, claim normalization.
- `format.test.mjs` (9): widths, wrapping, truncation, zh/en layouts, unbacked stamp, self-only, long input width safety, busy-turn meta line breaking (3-digit call counts).
- `plugin.test.mjs` (5): registrations & guidance text, execute happy path + render, language auto/explicit, rejection paths, guidance statuses.

Tests never touch the network or write files; `createProbe()` is exercised only by a live DSH tool call. `scripts/demo.mjs` is an offline manual preview.
