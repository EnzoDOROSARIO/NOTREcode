import { Effect, FileSystem } from 'effect'

/**
 * What the host's terminal shows and the file keeps: one line per call the helper's device made, and per decision the
 * host took. The terminal line stays under 160 characters so a wide command or a long did cannot wrap the session
 * screen; the JSONL file keeps the same facts, one object per line, full timestamp and caller included.
 *
 * Nothing secret reaches here: the entry holds the operation id, who called, the verdict and a short preview the host
 * approves (a command, a path); never a device token, a pairing link or a file's contents.
 */

/** The terminal line's cap: a wide command or a long did must not wrap the host's session screen. */
export const auditLineLimit = 160

/** What a call came out as, in the log's vocabulary. */
export type AssistAuditVerdict = 'read' | 'approved' | 'trusted' | 'refused' | 'unanswered' | 'denied'

export interface AssistAuditEntry {
  /** When the call was seen, from the host's clock (UTC in the terminal line, epoch millis in JSONL). */
  readonly at: number
  /** The caller's participant id: a paired device's `did:key`, which is the only caller a session guards. */
  readonly caller: string
  readonly operation: string
  readonly verdict: AssistAuditVerdict
  /** A bounded preview of what the call would do (`command=...`, `path=...`), or why it was denied. */
  readonly detail?: string | undefined
}

/** `HH:MM:SS` in UTC: the same on every machine, so a recorded session reads the same. */
const clockOf = (at: number) => new Date(at).toISOString().slice(11, 19)

const shortened = (caller: string) => (caller.length <= 24 ? caller : `…${caller.slice(-23)}`)

/** The host's log in both forms: the bounded terminal line and the JSONL record it appends. */
export class AssistAudit {
  /** The terminal line's cap, in characters. */
  static readonly limit = auditLineLimit

  /** The terminal line for one call: time, verdict, operation and caller, capped at 160 characters. */
  static line(entry: AssistAuditEntry): string {
    const detail = entry.detail === undefined || entry.detail.length === 0 ? '' : ` (${entry.detail})`
    const text = `${clockOf(entry.at)} ${entry.verdict.padEnd(10)} ${entry.operation} ${shortened(entry.caller)}${detail}`
    return text.length <= auditLineLimit ? text : `${text.slice(0, auditLineLimit - 1)}…`
  }

  /** One JSONL record: the same facts, complete and machine-readable. */
  static json(entry: AssistAuditEntry): string {
    return JSON.stringify(entry)
  }

  /** Appends one entry to the host's audit file, creating it on the first call. */
  static append(path: string, entry: AssistAuditEntry): Effect.Effect<void, never, FileSystem.FileSystem> {
    return Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      yield* fs.writeFileString(path, `${AssistAudit.json(entry)}\n`, { flag: 'a' })
    }).pipe(
      // The session must not break because its own log file cannot be written: the failure is logged with its path and
      // the session keeps serving, so a read-only project directory never takes the help session down.
      Effect.catchTag('PlatformError', error => Effect.logWarning(`could not append to the help session audit file ${path}`, error.message)),
    )
  }
}
