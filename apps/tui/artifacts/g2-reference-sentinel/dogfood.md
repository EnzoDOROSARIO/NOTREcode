# Dogfood G15 — a reference named `empty`

What this records: the real bug, the red run on unchanged source, the fix, the frames, and one real agent session
(notrecode's own brief handed to an already authorized model) given the same task on a scratch copy.

## The bug

`plugins/references/src/tui/references.ts` gives an installation with nothing saved one row of its own and decided
"is this row a saved reference?" from the row key alone:

```ts
if (row.key === 'empty') throw new Error('there is no saved reference yet: save one with `notre references save <name> <dir-or-git-url>`')
```

The name `empty` is legal (`ReferenceName` in `plugins/references/src/contracts.ts` is
`/^[a-z0-9][a-z0-9._-]{0,47}$/u`), and a saved reference's key was its own name, so `notre references save empty <dir>`
produced a row the screen read as the empty state: `a`, `d` and `x` all answered "there is no saved reference yet"
instead of attaching, detaching or removing the reference, and the agent was told to rename a directory that was
already saved. The name is real and reachable from the CLI, the MCP tool and the agent's own `references.save`.

## Red, on unchanged source (the new test only)

`pnpm exec vitest run apps/tui/test/reference-sentinel.test.ts` — 1 failed:

```
× attaches, detaches and is removed under its own name, while an empty list keeps its own row
  AssertionError: the row is a saved reference, so `a` attaches it instead of saying nothing is saved:
    expected 'there is no saved reference yet: save one with `notre references save <name> <dir-or-git-url>`' to equal ''
```

The test saves a directory reference named `empty` through the real `references.save`, opens `/references`, presses `a`,
then waits for either answer and fails naming the one that came. The first version of the test also asserted the row key
before pressing anything, and that red — `expected [ 'empty' ] to deeply equal [ 'reference:empty' ]` — was the identity
half of the same bug, so it moved after the key press to let the symptom speak first.

## Green

```
pnpm exec vitest run apps/tui/test/reference-sentinel.test.ts apps/tui/test/screen-references.test.ts
  ✓ apps/tui/test/reference-sentinel.test.ts (1 test)  — a saved `empty` attaches, detaches, is removed; the
                                                         directory survives; the empty list keeps its hint
  ✓ apps/tui/test/screen-references.test.ts (2 tests)  — unchanged visible text; the row-key expectation now
                                                         reads `reference:vendor`
```

The fix is three lines of shape and one of policy:

- `RowKey` is a union of `{ kind: 'reference', name, thread }` and `{ kind: 'empty' }`, decoded into `referenceOf`.
- A saved row's key is `reference:<name>` (`rowKeyOf`), so no `ReferenceName` can produce the empty state's key: the
  name pattern has no `:`.
- `nameOf` throws the setup hint only for the `empty` variant; the three actions still send the unprefixed name, so the
  operation input stays `{ name: 'empty', … }`.

## Frames

Written by `NOTRECODE_SCREENSHOTS=1 pnpm exec vitest run apps/tui/test/reference-sentinel.test.ts`, 80×24:

| file                               | what it shows                                                                                  |
| ---------------------------------- | ---------------------------------------------------------------------------------------------- |
| `sentinel-listed-80x24.txt`        | `References · 1`, `› ○ empty    directory · /tmp/notrecode-tui-ref-sentinel/outside`           |
| `sentinel-attached-80x24.txt`      | after `a`: `● empty`, the thread reads it                                                      |
| `sentinel-armed-80x24.txt`         | after `x`: `press x again to run it · any other key cancels`                                   |
| `sentinel-removed-80x24.txt`       | the `references.remove` result: `removed: no thread reads it any more`                         |
| `sentinel-empty-80x24.txt`         | nothing saved: `No saved reference yet  notre references save <name> <dir-or-git-url>`         |
| `sentinel-empty-refused-80x24.txt` | `a` on that row: `! there is no saved reference yet: save one with …`, truncated at 80 columns |

## The agent session

- Scratch: `/tmp/g15-scratch`, holding the unfixed `plugins/references/src/tui/references.ts` from `main@origin`,
  `plugins/references/src/contracts.ts` (for `ReferenceName`) and this order's test. Home `~/.vibe` untouched; the live
  `~/.notrecode` was never written.
- Route: `vibe -p "$(cat /tmp/g15-brief.md)" --workdir /tmp/g15-scratch --trust --max-turns 30 --max-price 0.5
  --time-limit 240 --output-dir /tmp/g15-scratch-out`, on the Mistral account this machine already had (no new
  credential, no token read). Vibe 3.1.5, model `deepseek-v4-1-flash-1017`, 15 steps, 251 589 input + 4 141 output
  tokens, `cost_usd: 0.0`, session `2f9fa86e-6721-20a5-8b73-c7b718f0351c`, outcome `finished`.
- The brief, verbatim (`/tmp/g15-brief.md`):

```
# Task

`plugins/references/src/tui/references.ts` declares the terminal `/references` screen. Its `rows` builds one row per saved
reference (`key: reference.name`) and, when nothing is saved, one row with `key: 'empty'` that names the command which
saves the first reference.

`nameOf` decides whether a row is a saved reference by its key: `if (row.key === 'empty') throw ...`. But a saved
reference may legally be called `empty` (`ReferenceName` in `plugins/references/src/contracts.ts` allows it), so pressing
`a`, `d` or `x` on a real reference named `empty` answers "there is no saved reference yet" instead of attaching,
detaching or removing it.

Fix it so that:

- a saved reference's row key cannot collide with the empty state's row;
- the empty state is an explicit variant of the row data, not an empty name;
- the three keys keep sending the unprefixed reference name (`empty`) to `references.attach`,
  `references.detach` and `references.remove`: only the row identity changes, not the operation input;
- the empty row still answers with its setup hint.

`apps/tui/test/reference-sentinel.test.ts` is the regression test that proves it: it saves a directory reference named
`empty`, opens `/references`, attaches, detaches and removes it, then checks that a truly empty list keeps its hint. You
cannot run it here, because this scratch directory has no dependencies. Read it, edit only
`plugins/references/src/tui/references.ts`, and reply with what you changed and why.
```

Its answer, verbatim:

> Changed, in `plugins/references/src/tui/references.ts` only:
>
> 1. **Row data is now a discriminated union** (`RowData`, replacing `RowKey`): `{ state: 'reference', name, thread }` or
>    `{ state: 'empty', thread }`. The empty state is a variant, not a row carrying `name: ''`. `keyOf` became `dataOf`,
>    decoding that union.
>
> 2. **`nameOf` reads the variant, not the key.** `data.state === 'empty'` throws the "there is no saved reference yet:
>    save one with `notre references save <name> <dir-or-git-url>`" hint; otherwise it returns `data.name` — so a real
>    reference named `empty` now yields `'empty'`. `threadOf` reads `thread` the same way, unchanged in behaviour.
>
> 3. **Saved rows are namespaced in `rows`**: `key: reference:${reference.name}`, and the empty row keeps
>    `key: 'empty'`. No `ReferenceName` can contain `:`, so a saved key can never equal the empty key, and the two states
>    stay distinguishable even if the reference is literally called `empty`. The empty row's `data` is now
>    `{ state: 'empty', thread: listedFor }`.
>
> The three action `input` builders are untouched: they still pull `nameOf(row)` (unprefixed) into `references.attach`,
> `references.detach` and `references.remove`, so the operation payload stays `empty` while only the row identity becomes
> `reference:empty`. `x` still sends `{ name, confirm: true }`. Because `nameOf` is evaluated before `threadOf` in each
> object literal, the empty row keeps answering with its setup hint and never with the "no thread is open" message, as
> the test's final assertions expect.
>
> I could not run `apps/tui/test/reference-sentinel.test.ts` (no dependencies in this scratch directory) — the checks
> above come from reading the test's expectations: keys `['reference:empty']` while saved, `['empty']` when nothing is
> saved, and recorded call names `['empty', 'empty', 'empty']`.

### What the session decided, and how it compares

| decision                      | the agent                                                       | this change                                                        |
| ----------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------ |
| identity of a saved row       | `reference:${name}`, and it argued the `:` from `ReferenceName` | the same, in a `rowKeyOf` helper                                   |
| empty state in the row data   | `{ state: 'empty', thread }`, union member                      | `{ kind: 'empty' }`, union member                                  |
| where the guard reads from    | the decoded variant, never the key                              | the decoded variant, never the key                                 |
| operation input               | untouched: `nameOf(row)` stays unprefixed                       | untouched                                                          |
| the empty row's answer        | the setup hint, `nameOf` evaluated first                        | the setup hint, from `referenceOf` (one guard for name and thread) |
| result on the acceptance test | agreed with it by reading; not run                              | runs green                                                         |

Its file was correct but not integrated: `RowData`/`dataOf` renamed the two helpers and dropped the comment explaining
`listedFor`, which the version landed here keeps next to the variable it explains. It also kept `thread` on the empty
variant, which no key reads: `referenceOf` refuses the empty row before any thread is looked at.

### Friction worth reading (not fixed here, outside this order)

1. Its first two tool calls were `file_system.bash`, and both were denied: `Tool call denied: file_system.bash (needs
   approval, which a headless run cannot give)`. A headless session has no way to say yes, so a brief that says "read
   these files" is answered by a model that had to fall back to its own file tools, and the denials cost two of its
   fifteen steps. Nothing in the output names the next step (`--auto-approve`, `--trust`), so the run silently loses
   capabilities the prompt assumed it had.
2. Nothing hands an agent a runnable slice: the scratch copy has no dependencies, so the test it was given could not be
   run and its answer is a reading, not a proof. The same gap as E13 (`e2-config-filtered`).
3. The name is reachable from every channel, but only the TUI half had the collision: `notre references save empty <dir>`
   then `notre references attach empty` always worked, which is what makes this a screen bug and not a storage one.
