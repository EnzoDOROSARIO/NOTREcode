import { type ChildCommand, type ChildEntry, OwnChild } from '@notrecode/host'

export type { ChildCommand }

/**
 * Where one of the plugin's own child entries runs from: `backup-main.ts`, `check-archive-main.ts` or
 * `database-copy-main.ts`, the files the server spawns so a copy, an archive or a reread stays off its event loop.
 *
 * A checkout ships those files beside this module; a shipped bundle ships chunks, so naming `./backup-main.ts` beside
 * `dist/chunks/*.mjs` named a file no installation has and the child never started (the live server runs the bundle).
 * `OwnChild` answers for both. When this build can do neither, `command` answers `undefined` and the caller refuses out
 * loud: a gate backup that silently ran inside the server is the bug this design removes.
 */
export class Child {
  /** One gate backup (`backup-main.ts`), the child that outlives the server. */
  static readonly backup: ChildEntry = { file: 'backup-main.ts', hidden: '__backup' }
  /** The full check of one archive (`check-archive-main.ts`), kept off the server's event loop. */
  static readonly check: ChildEntry = { file: 'check-archive-main.ts', hidden: '__check-archive' }
  /** One checked copy of the live database (`database-copy-main.ts`), with its reader and its copier: three roles of one file. */
  static readonly copy: ChildEntry = { file: 'database-copy-main.ts', hidden: '__copy-database' }
  static readonly command = OwnChild.command
  static readonly args = OwnChild.args
  /** `moduleUrl` is this module unless a test names another. */
  static readonly of = (input: {
    readonly entry: ChildEntry
    readonly execPath: string
    readonly script: string | undefined
    readonly moduleUrl?: string | undefined
  }) => OwnChild.of({ ...input, moduleUrl: input.moduleUrl ?? import.meta.url })
  /**
   * What `ps` shows of a running child: the source file's name, or the hidden command that re-entered the bundle. Both, so
   * a live child is proven live whichever way this build started it, and a reused pid is still proven not to be one.
   */
  static readonly marks = (entry: ChildEntry) => [entry.file.replace(/\.ts$/u, ''), entry.hidden]
}
