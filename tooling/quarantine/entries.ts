import quarantine from './quarantine.json' with { type: 'json' }

/**
 * One test kept out of the gate: `quarantine.json` holds these, `main.ts` decides whether an entry is still honest, and
 * `vitest.config.ts` reads the file list to leave them out of the `unit` project and into the `quarantine` one.
 */
export interface QuarantineEntry {
  /** Repository-relative test file, as vitest collects it. */
  readonly file: string
  /** The flaky test's name; `null` when the whole file is under suspicion. The job runs the whole file either way. */
  readonly name: string | null
  /** Who fixes it. An entry without a person is a delete in slow motion. */
  readonly owner: string
  /** The day the quarantine started, `YYYY-MM-DD`: an entry older than 14 days fails the unit suite. */
  readonly since: string
  /** What flakes, and how it shows. */
  readonly reason: string
  /** The `plans/17-verification-debt.md` row that tracks the fix. */
  readonly issue: string
}

/** The entries exactly as the data file holds them; `main.ts` validates every field before trusting one. */
export const quarantineEntries: ReadonlyArray<QuarantineEntry> = quarantine.entries

/** One label per entry, for a log line: the file, and the test when the data names one. */
export const labelOf = (entry: QuarantineEntry) => (entry.name === null ? entry.file : `${entry.file} > ${entry.name}`)

/** The test files the `unit` project leaves out and the `quarantine` project runs instead. */
export const quarantinedFiles: ReadonlyArray<string> = [...new Set(quarantineEntries.map(entry => entry.file))]
