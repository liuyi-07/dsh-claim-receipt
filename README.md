# Claim Receipt · 验收回执

[![tests](https://img.shields.io/badge/tests-31%20passing-10130F)](tests/) [![dependencies](https://img.shields.io/badge/runtime%20deps-0-F0441B)](#privacy--permissions) [![license](https://img.shields.io/badge/license-MIT-5c635a)](LICENSE)

[中文](README.zh-CN.md)

**A claim-by-claim evidence receipt for DeepSeek Harness answers.**  
Turns "it works" into checkable proof from the current turn's own tool records.

![Claim Receipt preview](docs/preview.png)

A DSH host plugin that registers one tool (`receipt`) and a short system-prompt section. When a turn did checkable work, the agent calls `receipt` with the completion claims it is about to make. The tool checks each claim against what actually happened **in this turn** — command exit codes, files written, HTTP status, git — and returns a receipt the agent appends verbatim at the end of its answer.

```text
╭─ CLAIM RECEIPT ───────────────────────────────
│
│  No. 20261219-18198610
│  2026-12-19 08:01 UTC · T1 · 5 calls
│
├─ FULLY BACKED ──────────────────────────────
│  ✓ 4 backed ✗ 0 contradicted ○ 0 unproven
│  · 1 self-claim
│
│  ✓ All 26 tests pass
│    npm test · 26 passed · exit 0
│  ✓ README.md was written
│    README.md · 5.0 KB · present on disk
│  Self-claim: The sign-in flow feels great
│
├─────────────────────────────────────────────
│  Evidence: this session's own tool record;
│    only the listed claims are checked.
│  ○ / ✗ items are not backed; a receipt is
│    not a guarantee of correctness.
╰─────────────────────────────────────────────
```

The whole receipt above is produced by the real engine — run `npm run preview` to regenerate it offline.

## Why this exists

When an AI agent says "done, all tests pass", you usually get a wall of text, not evidence. Asking it to double-check itself produces more text. Claim Receipt removes the self-report from the loop: **the claim comes from the agent, the evidence comes from the session log, and the verdict comes from code.**

- It reads only the **latest turn** of the session (from its `turn/start`), never earlier turns or memory.
- A claim with no matching tool record is **○**, never "probably fine".
- A claim contradicted by a record (exit code 1, HTTP 404, file missing) is **✗**.
- Opinions and forecasts ("feels fast", "production-ready") can never be stamped as evidence — they stay **· self-claim**.
- The receipt is a single monospace block: easy to paste into an issue, a PR review, a group chat, or a customer hand-off.

## Quick start

**Requires** DeepSeek Harness `0.3.0-rc.4` (the host APIs used: `tools.register`, `systemPrompt.section`, `sessionQuery.readSession`). Node is only needed for development/tests; the plugin itself is plain ESM with zero runtime dependencies.

```bash
git clone https://github.com/liuyi-07/dsh-claim-receipt.git
cd dsh-claim-receipt
npm test          # 31 tests, no install step needed
npm run preview   # see a full receipt without touching DSH
```

Install the bundle into DeepSeek Harness.

**From GitHub, one line** (CLI; add `--profile <name>` to target a specific profile):

```bash
dsh plugin add github:liuyi-07/dsh-claim-receipt
```

Or install the prebuilt tarball from [Releases](https://github.com/liuyi-07/dsh-claim-receipt/releases) (`dsh-claim-receipt-0.1.0.tgz`). There is no build step and no install script — the package is plain ESM with zero runtime dependencies.

**Or from a local checkout:**

1. Clone this repository (or download it).
2. Open **DeepSeek Harness → Plugins**, install a local bundle from the `dsh-claim-receipt` folder (or, from the agent side, install the bundle with `plugin_manager` → `install_bundle` pointing at the absolute folder path).
3. Make sure the **dsh-claim-receipt** row is enabled, and restart DeepSeek Harness if the host asks for it.
4. Start a session and ask for a receipt: *"修完这个 bug，跑测试，然后给我一张验收回执"* / *"Fix it, run the tests, then receipt the result."*

That is the whole workflow. You do not call the tool yourself; the injected guidance tells the agent when and how to use it. If it does not call the tool, ask for the receipt explicitly, or say *"用 receipt 工具核对你的完成声明"*.

> Name note: this project is `dsh-claim-receipt` (repository `liuyi-07/dsh-claim-receipt`). The npm package called `dsh-receipt` belongs to a different author; it is not this plugin.

### What you get back

The tool returns and the agent appends:

| Marker | Meaning | How it is decided |
| --- | --- | --- |
| ✓ | backed | A matching record exists **and** the probe agrees |
| ✗ | contradicted | The record exists but disagrees (non-zero exit, HTTP 4xx/5xx, missing file) |
| ○ | unproven | No usable record for this claim (no matching command, timeout, file never written this turn) |
| · | self-claim | Explicitly or implicitly not machine-checkable; never evidence |

The header stamp is `FULLY BACKED` when nothing is ✗/○ and at least one ✓ exists; `UNVERIFIED ITEMS` otherwise; `SELF-CLAIMS ONLY` when every item is ·. Chinese receipts use `全部有据` / `有未核实项` / `仅自述`.

## Claim kinds and the exact evidence they use

| `kind` | What the tool looks at (current turn only) | ✓ when | ✗ when | ○ when |
| --- | --- | --- | --- | --- |
| `tests` | Last matching test command: `npm/pnpm/yarn/bun test` (incl. `test:*` scripts), `node --test`, `pytest`, `python -m pytest`, `vitest`, `jest`, `mocha`, `ava`, `tap`, `playwright test`, `cargo test`, `go test`, `dotnet test` | exit 0 | exit ≠ 0 (including `[exit code: N]` in output and `isError`) | no matching command |
| `build` | Last matching build command: `npm/pnpm/yarn/bun [run] build`, `vite build`, `tsc`, `cargo build`, `go build`, `dotnet build`, `cmake --build`, `gradle build`, `mvn package\|verify`, `make` | exit 0 | exit ≠ 0 | no matching command |
| `files` | Paths in `targets` (or all files written this turn when omitted): written/edited by this turn's `write` / `edit` / `apply_patch`, then `stat`-ed on disk | written **and** exists | recorded as written but missing on disk | not recorded as written this turn |
| `live` | Real HTTP GET to each URL in `targets` or in the claim text; follows redirects, 8 s timeout, reads only the status (body is cancelled/discarded) | every URL answers 2xx/3xx | any URL answers another status | unreachable, timeout, or no http(s) URL found |
| `git` | Last git state-changing command this turn (`git commit`, `push`, `tag`, `merge`, `rebase`, `cherry-pick`); read-only git commands are not evidence | exit 0 | exit ≠ 0 | no matching command |
| `auto` | Infers one of the above from the claim wording; otherwise `note` | same as inferred kind | same as inferred kind | same as inferred kind |
| `note` | Nothing — shown as `· self-claim` | — | — | — |

Details worth knowing:

- **Exit code rule:** a trailing `[exit code: N]` in the result text wins; otherwise `isError` means 1, and no trailer with no error flag means 0. `tests` details show the parsed pass count when present (`26 passed`, `pass 26`, `26 passing`, `26/28 passed`, `26 项测试通过` …); a count is display-only and never overrides the exit code.
- **Command matching is a curated list.** `tests` covers the runners listed above; `build` covers the build commands listed above. A command outside those lists is ○ (never a guessed ✓). See [docs/DETAIL.md](docs/DETAIL.md) for the exact regexes.
- **Files:** relative paths resolve against the session workspace (`session.cwd`). A file that was already on disk but not written this turn is ○ with "no write record this turn".
- **Live probes are optional tools in the agent's hands:** only `http(s)` URLs are fetched, the response body is not retained, and the check is status-only.
- **Language:** `zh` / `en`, or `auto` (follows the latest user message). Numbers are stable for identical inputs; the `No.` is `YYYYMMDD-<8 hex of sha256 over turn, language and item verdicts>` — a **fingerprint, not a cryptographic signature**. Someone can edit the plain text after the fact; this is not a tamper-proof certificate.

## Example tool call

```json
{
  "claims": [
    { "text": "All 26 tests pass", "kind": "tests" },
    { "text": "README.md was written", "kind": "files", "targets": ["README.md"] },
    { "text": "The demo is live at https://example.com", "kind": "live" }
  ],
  "lang": "auto"
}
```

The tool response contains `{ receipt, status, counts, number, guidance }`. `guidance` tells the agent what to do next: if anything is ○/✗ it must not present those claims as done — it either runs the missing check, or corrects the claim and calls `receipt` again.

## Privacy & permissions

- **Reads:** the active session snapshot via `sessionQuery.readSession` (events only), and `stat` of files named in `files` claims. It never reads file contents for verification.
- **Runs:** no shell commands of its own. It parses the commands the agent already ran this turn and their results.
- **Network:** only the `live` kind performs outbound requests, to URLs the agent supplied in a claim. Nothing else leaves your machine. There is no telemetry, no account, no server.
- **Dependencies:** none at runtime. No build step: `index.js` + `lib/` are the plugin.
- **Note on SSRF:** because `live` probes fetch URLs chosen by the model, a prompt-injected agent could ask the plugin to GET a local or intranet URL. Only the status code is returned to the model (the body is not), and local file schemes are never fetched. If that threat model matters to you, stick to `tests` / `files` / `build` / `git` for untrusted content, or review the claim list before allowing a `live` probe. This is documented rather than hidden.

## Limits — what a receipt does not prove

A receipt is a record of **what the tools reported this turn**, checked by a deterministic parser. It is deliberately narrow:

- Exit code 0 means the command exited 0 (or, if the tool result had neither an error flag nor an `[exit code: N]` trailer, was recorded without an error). It does not prove the command was the right check, that tests were meaningful, or that the code is correct.
- Only the **latest turn** is consulted. Work from earlier turns must be re-verified to appear here.
- Tool-name matching is a curated list; a custom command wrapper may not be recognized (it will be ○, never a fake ✓).
- `files` checks presence and write history, not that the file contents are what the agent says.
- `live` checks an HTTP status, not that the page shows what the agent claims.
- There is no signature or external timestamp authority. The number is a reproducibility fingerprint, not an anti-forgery seal.
- Subtle or self-serving phrasing in a claim is still chosen by the agent. The receipt audits the facts it can match; read the claim text itself.

## Development

```bash
npm test                 # 31 unit tests: engine, formatter, plugin registration
npm run preview          # full receipt rendered from a synthetic session (offline)
node scripts/demo.mjs --en --json   # machine-readable sample
```

Project layout:

```text
index.js              plugin entry: registers the `receipt` tool + guidance
lib/engine.js         event pairing, turn slicing, claim checks, fingerprint
lib/format.js         display-width-aware receipt renderer (CJK counts as 2 columns)
lib/probes.js         real filesystem stat + HTTP GET probes
locale/               plugin metadata in en / zh
scripts/demo.mjs      offline, deterministic demo
tests/                node:test suites, synthetic events, no network
docs/DETAIL.md        design, event contract, threat model
```

See [docs/DETAIL.md](docs/DETAIL.md) for the session-event contract, how each probe works, and the design rules. Issues and pull requests are welcome.

## License

[MIT](LICENSE) © 2026 liuyi-07
