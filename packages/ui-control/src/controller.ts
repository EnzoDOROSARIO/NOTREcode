import type { Effect, Schema } from 'effect'
import type { UiCaller, UiCommand, UiCommandRefused } from './command.ts'
import type { UiCommandRecord } from './command-log.ts'
import type { UiSnapshot } from './snapshot.ts'

/**
 * The one control layer a surface exposes, and the only thing a driver touches. The web app, the TUI, a fake for tests, an
 * MCP server and a Playwright helper each implement or consume this interface; none of them invents its own way to click,
 * type, open a panel or wait for the frame, so a script that drives the web UI drives the TUI by changing which controller
 * it talks to.
 */

/** What one call left behind: the log entry a replay writes, and the frame that is on screen once it is done. */
export interface UiRunResult {
  readonly record: UiCommandRecord
  readonly snapshot: UiSnapshot
}

export interface UiController {
  /** Every command this surface offers, with its authority, precondition and affected paths. Nothing is run to answer it. */
  readonly commands: () => ReadonlyArray<UiCommand>
  /** The frame as it stands: the last published snapshot. */
  readonly snapshot: () => Effect.Effect<UiSnapshot>
  /**
   * Run one command. `caller` is required, not defaulted: every adapter states whether a person or an agent drove, and the
   * authority check reads the same field for both. The input is the raw value a driver sent; only the command's Schema
   * decodes it.
   */
  readonly run: (id: string, input: Schema.Json, caller: UiCaller) => Effect.Effect<UiRunResult, UiCommandRefused>
  /**
   * Resolve once the queue is empty, every effect and kernel call a command started has finished and the frame is drawn --
   * the snapshot `snapshot()` returns already includes them. It is a signal, not a poll: no timer, no retry loop, no
   * deadline, so it is free to await after every command and a driver never reads a half-drawn frame. An implementation
   * that cannot keep that promise fails the `settles as a signal` conformance check instead of returning early.
   */
  readonly settled: () => Effect.Effect<void>
  /** The log a replay adapter writes: one record per call, refused ones included, in the order they happened. */
  readonly records: () => Effect.Effect<ReadonlyArray<UiCommandRecord>>
}
