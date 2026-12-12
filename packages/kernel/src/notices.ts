import { Context, Effect, Option } from 'effect'

/**
 * One line a person should read once: something the plugin decided not to do, and the command that changes it. Golden
 * rule 11 draws the border between this and a log record — a log record is for whoever reads the log, a notice is for
 * the person in the terminal, so no timestamp, fiber id or `WARN` tag ever reaches them.
 */
export interface Notice {
  /** Stable per subject (`triggers:untrusted-project:<path>`): it is what "already shown" is remembered by. */
  readonly id: string
  /** The whole line, in the words a person reads: what did not happen, then the one step that changes it. */
  readonly line: string
}

/** Where a notice lands in this process. The CLI prints it and remembers it; a daemon logs it. */
export interface NoticesShape {
  /** Raises one notice. Best-effort: a channel that cannot write loses the line, never the call that raised it. */
  readonly raise: (notice: Notice) => Effect.Effect<void>
}

/**
 * The notice channel of the process that runs this generation. A plugin raises into it instead of logging a WARNING,
 * so the same fact reads as one human line on a terminal, as a log record under `notre serve`, and as a check in
 * `notre doctor`.
 */
export class Notices extends Context.Service<Notices, NoticesShape>()('notrecode/Notices') {}

/**
 * Raises a notice when the process has a channel, and logs it when it does not (a runtime no entry point wired a sink
 * for). Read from the context, so a plugin that raises one carries no requirement on the boot: a kernel a test builds
 * from a subset of services still composes.
 */
export const raiseNotice = (notice: Notice): Effect.Effect<void> =>
  Effect.contextWith(context =>
    Option.match(Context.getOption(context, Notices), {
      onNone: () => Effect.logWarning(notice.line),
      onSome: notices => notices.raise(notice),
    }),
  )
