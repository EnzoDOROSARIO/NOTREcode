# CLI output scorecard — summary of the 2026-11-29 audit

> Versioned 2026-11-29 from the lead thread's working copy (`plans/cli-output.md` plus its `cli-output/` and
> `cli-output-2/` capture dirs). Only the summary is versioned: the 574-row scorecard, the 2,683 captures and the
> 87 competitor captures stay in the scratch audit and are reproducible with the protocol below. Audit base:
> `main@origin` `jj:58d4a5cc71`; the remote moved during the audit, so pin that SHA when reading the numbers.

Status: `DECIDED` finding. The presentation candidates are `CANDIDATE`; no source edit, operation, permission, schema
or implicit network/auth change is part of the plan.

## Goal and evidence

Every public `mao` command should answer what happened, what matters and what to do next; scripts get only documented
data and stable failure semantics. Scope: printed help, generated operations, bespoke commands and CLI-side handoffs to
REPL/TUI/protocols. The TUI is not redesigned here. Survey host: macOS, Node v24.11.1, 2026-11-29.

| Measure | Number |
| --- | --- |
| Discovered CLI entry paths/modes | 566 (106 roots; 495 guide rows, deduplicated, plus explicit help/version/headless/completion) |
| Fully probed main paths | 198, with every mode |
| Base captures + supplemental fixture captures | 2,683 + 310 |
| Scorecard rows | 574 (includes 10 inferred nested group nodes) |
| Scores | 4 → 3 · 3 → 268 · 2 → 38 · 1 → 21 · `U` → 244 |
| Validator / existing render parity | passed · 5/5 |
| Supplemental remote parity | 20/21 (one pre-existing B1 mismatch: `b1-config-schema` lacks the new `runs.maxRedrives` line) |

`U` means the domain output was not covered or the recorder was inconclusive; a graded refusal is only a refusal grade,
and active state still needs a fixture. 60 graded rows use a checked-in domain transcript to supplement parser-only
probes. Seven deadline-bounded recordings (live watch/ACP without a client) prove neither success nor failure. 244 rows
are `U`, mostly parser/help-only or gated scenarios. No broad code gate was run for this read-only plan.

Capture protocol, reproducible: one capture script per surface (`capture`, `deepen`, `more`, `queries`) driving the real
Node entry point, with clean `HOME`, `MAOCODE_HOME`, workdir and temp dir, no inherited provider credentials, the
scripted model, no live daemon/relay/production project. Each case keeps verbatim `.stdout`/`.stderr` plus a same-stem
`.json` (argv, exit, timeout, width, bytes). PTY output is merged and keeps terminal control codes; pipes preserve
channels. Private scratch prefixes and one-use URLs are scrubbed. Explicit PTY80 is a real winsize, not a `COLUMNS`
fake; `NO_COLOR` is measured on the same 80-column PTY. Ordinary pipe data, user text and protocol frames are not
reformatted.

Boundary: for risky writes, remote/interactive flows and fixtures unavailable on a sealed home, use parser rejection, a
feature-disabled report, help, existing parity, or mark unverified. A parser failure proves parsing only.

## Competitor decisions

87 real offline captures across 10 installed CLIs (gh, jj, Cargo, Bun, pnpm, uv, Deno, Codex, Claude Code, OpenCode);
published Vercel/Fly/Railway/Gemini/Charm examples are labelled as documentation, not local runs. OpenCode's offline MCP
query timed out — not an empty-state observation.

| Decision | Reference | Applies to `mao` as |
| --- | --- | --- |
| **Adopt** data/diagnostics split and explicit format | Cargo final NDJSON outcome on stderr diagnostics; uv quiet keeps data. Counterexamples: pnpm default chatter, Deno ANSI on a pipe. | stdout stays the result; `--quiet` intentionally hides human success (not JSON); opt-in verbose stays on stderr. O1/O4/O8. |
| **Adopt** one runnable empty-state action | Codex and Claude MCP empty guidance; Codex JSON `[]`. | Retain existing useful handlers; never present auth or plugin-off as empty. O3/O17. |
| **Adapt** alignment, state and time | uv aligned headers; jj full ids with TTY colours and explicit relative time; Fly/Railway readable detail. | Table + key/value, role styling never carries unique meaning, precise machine values, 80-cell identity-safe layout. O2/O3/O5. |
| **Adapt** named progress and paging | uv unknown spinner → actual 1/2 → ready; Vercel copyable next + JSON cursor. | Preserve limit/filter/target in the page recipe; progress on TTY stderr only; never fabricate totals. O7/O8/O18. |
| **Adapt** errors and help examples | gh typo/auth, format examples, jj invalid revision. | One nearest actionable remediation, tiered no-boot help with examples, stable machine error codes. O4/O6. |
| **Reject** silent mode changes, colour-only status, a mandatory terminal styling dependency | Vercel documented-vs-target behaviour, Charm limits. | No automatic JSON on pipe, no theme/runtime import just to style lists, no relative time or ANSI inside records. |

## Ranked gaps

1. **Help loses leaves and disagrees with active routing.** `--help --all` cannot find nested verbs, and a root
   advertised there refuses its own `--help`. Explain gated commands; never force-enable plugins. O6.
2. **Long lists spill across 80 columns.** `threads list` at 80 prints a 36-char id, an ISO timestamp and a full Unicode
   title on one tab-spaced line with no header; the existing page hint drops `--limit 1`; `messages` uses a numeric
   `next`, not the thread cursor shape. O2/O7.
3. **Human and machine modes differ per command instead of being taught by help.** `chat` text is the answer while
   `chat --json` is run metadata; `--json -p` prints text. Parse errors already work on stderr. O1/O8.
4. **Useful health output buries the action.** `doctor` already has checks and hints, but the verdict is last and its
   wording claims a signed-in subscription in a scripted fixture with zero accounts. O11.

## Candidate chunks

O1 lock output mode and channel policy · O2 tables fit real terminal cells · O3 reuse key/value, status, empty and
relative time · O4 unify typed errors without moving JSON · O5 render generated results without raw noise · O6 honest,
runnable help tiers · O7 scannable thread lists, pages and messages · O8 responsive turns, progress separate from the
answer · O9 run and automation timelines with a next action · O10 plugin and pack actions show what changed · O11 setup
and doctor as a repair loop · O12 config, profiles and secret references · O13 usage, budgets and approvals · O14
server readiness, endpoints and lifecycle · O15 pairing, sharing and active access · O16 workspaces, checkpoints and
logs · O17 model, knowledge and integration inventory · O18 infrastructure plans and receipts · O19 close the generated
long tail with an inventory gate.

Shared seams: own policy at the CLI edge (the CLI plugin's output module is the public seam; the app's output module
writes and handles EPIPE; settings select modes before parse), and keep pure primitives under one policy — grapheme
cell widths, bounded tables with explicit alignment and vertical fallback instead of clipping ids, key/value blocks,
text-first status glyphs from semantic roles, relative time from an explicit `now` (absolute ISO in JSON), one error
block with one hint, and an empty state with scope plus one next command.
