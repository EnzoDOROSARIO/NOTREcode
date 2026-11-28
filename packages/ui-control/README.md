# @maocode/ui-control

One control layer for every surface: the web UI and the TUI are driven by the same commands, described by the same
snapshot, and settled the same way. WebMCP, the TUI MCP, replay, Playwright tests and scene viewers are all _drivers_ of
this layer -- none of them reaches into a DOM, a terminal buffer or a component tree.

This package is the contract and its proof. It adds no adapter; the web and TUI adapters plug in next (see
[How an adapter plugs in](#how-an-adapter-plugs-in)).

## The four pieces

| Piece             | Module               | What it is                                                                                                                                                                                                    |
| ----------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `defineUiCommand` | `src/command.ts`     | One declared user action: an id, a label, the input `Schema`, an optional `when` precondition on the snapshot, an authority, and the state paths it affects.                                                  |
| `UiSnapshot`      | `src/snapshot.ts`    | What the surface shows, as data: revision, place (web route or TUI screen), open overlays, focus, the visible list items with their ids, the composer's _length_, and each island's state keyed by island id. |
| `UiCommandRecord` | `src/command-log.ts` | One line of the log a replay writes: seq, command id, caller, decoded input, outcome, and the revision before and after.                                                                                      |
| `UiController`    | `src/controller.ts`  | The interface everything drives: `commands()`, `snapshot()`, `run(id, input, caller)`, `settled()`, `records()`.                                                                                              |

`defineUiCommand` validates at load -- the id is `area.verb`, every affected path is a dotted state path, the label is
not blank -- so a plugin with a typo throws where it is declared instead of at the first click.

### Refusals are data

Every refused call is a `UiCommandRefused` with one of four codes, the command, the caller, a message and a **hint** (the
next step, in the user's words). The four codes are the whole vocabulary a driver branches on:

| Code              | When                                            | What the driver does next                                                                          |
| ----------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `unknown-command` | No command has that id on this surface.         | Read `commands()`; the hint lists the ids.                                                         |
| `invalid-input`   | The command's `input` Schema refused the value. | Send what the Schema declares.                                                                     |
| `precondition`    | `when(snapshot)` is false.                      | Move the surface to the state the command needs, or read `commands()` for what this frame permits. |
| `authority`       | A `human` command was called by an agent.       | Ask the user to run it, or use a command whose authority is `any`.                                 |

### `settled` is a signal, not a poll

`settled()` resolves when the queue is empty, every effect and kernel call a command started has finished, and the frame
is drawn: the snapshot `snapshot()` returns already includes them. A controller implements it on a deferred the last
pending call succeeds -- no sleep, no retry loop, no deadline. That is what lets every driver run a command and then read
the frame without racing it, and it is what makes a Playwright helper, a WebMCP tool call and a TUI key press behave the
same way under `TestClock`.

### The snapshot never carries text

A snapshot holds `composerLength`, never the composer's contents, and `decodeUiSnapshot` parses with
`onExcessProperty: 'error'`: a surface that tries to smuggle the typed text (or a token, or a draft) into a snapshot, and
so into a replay file or a remote driver, fails to decode. The same holds for a log record.

## The conformance kit

`conformanceChecks(fixture)` returns nine named checks; `runConformance(fixture)` runs them in order. A fixture describes
the controller it tests -- a `make` that builds a fresh one, and three commands: one any caller may run, one only a human
may run, one its `when` already refuses, plus a slow one whose work signals `started` and waits for `gate` so the kit can
watch `settled()` wait on real work.

| Check                                                                    | Proves                                                                                                                                   |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `lists its commands with authority, preconditions and affected paths`    | what a driver can discover without running anything                                                                                      |
| `publishes a frame the snapshot contract accepts`                        | `uiSnapshotFindings` is clean: unique ids, place and surface agree                                                                       |
| `refuses an unknown id and leaves the frame alone`                       | `unknown-command`, with the id named and no revision moved                                                                               |
| `decodes the input with the command's Schema`                            | `invalid-input` on a bad value; the log holds the **decoded** input                                                                      |
| `refuses a command whose precondition is false, and says why`            | `precondition`, with a reason and a next step                                                                                            |
| `refuses a human command for an agent caller`                            | `authority` for `{ _tag: 'agent' }`, and the same command runs for a person                                                              |
| `raises the revision on a state change and leaves it alone on a refusal` | the revision is the frame's identity                                                                                                     |
| `settles as a signal: after the work, without waiting on a clock`        | no clock advance on an idle controller, the published frame, pending work keeping it open, and two identical runs producing the same log |
| `records one entry per call, in order, for a replay`                     | one record per call, refusals included, numbered from 0                                                                                  |

`src/memory.ts` is the in-memory reference controller that passes all nine; `test/conformance.test.ts` runs the kit
against it, one test per check.

## How an adapter plugs in

Every adapter is the same three steps, and the chunk that adds it only writes an adapter, not a new protocol:

1. **Describe the surface.** Map the commands it offers to `defineUiCommand` declarations, and build a `UiSnapshot` from
   what the surface shows: the web app from its route, its open islands and its lists; the TUI from its screen, focus and
   list rows. Publish the frame after every change with the revision raised once per applied command.
2. **Implement `UiController`.** `run` decodes the input with `decodeUiInput`, checks authority, checks `when`, applies
   the change, publishes the frame, starts the work (a kernel call through the operation registry), and settles the
   deferred the last pending call succeeds. `records()` returns the append-only log; the replay adapter writes it and
   compares a re-run against it.
3. **Run the kit.** Add a test file with a fixture and the same one-test-per-check loop. An adapter that fails a check
   names the contract it breaks, and no surface ships without a green kit.

From there each driver only needs its own thin bridge, all of them over one `UiController`:

- **WebMCP** and the **TUI MCP** expose `commands()`, `snapshot()` and `run()` as MCP tools; an agent caller arrives as
  `{ _tag: 'agent', name }`, so a `human` command is refused with `authority` on both.
- **Playwright** and scene viewers wait on `settled()` and address rows by the ids in `snapshot().items`, so a selector
  moves between a desktop run, a phone run and the TUI unchanged.
- **Replay** writes `records()` and drives a fresh controller with it, comparing the frame it reaches and the revision on
  both sides of every call.

## Status

Chunk 1: the contract, the kit and the reference controller, with no existing code changed. The web adapter, the TUI
adapter and the MCP bridges are later chunks and each lands with its own green kit.
