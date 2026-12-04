import { Effect, Schema } from 'effect'

/**
 * The supervisor's one door to a pseudo-terminal. `effect/process` spawns pipes, never a terminal, so a shell that needs
 * line editing, colours and a size gets the prebuilt `@lydell/node-pty` (darwin and linux binaries, no install script).
 * It is imported only here, and only when a terminal starts: a supervisor that never opens one never loads the addon.
 * Listed in `packages/transport/test/no-node-imports.test.ts`.
 */
class PtyUnavailable extends Schema.TaggedError<PtyUnavailable>()('PtyUnavailable', { message: Schema.String, hint: Schema.String }) {}

export interface Pty {
  readonly pid: number
  readonly write: (data: string) => void
  readonly resize: (size: { readonly cols: number; readonly rows: number }) => void
  /** SIGHUP, as a terminal window closing sends it. */
  readonly hangUp: () => void
  readonly onData: (listener: (data: string) => void) => void
  readonly onExit: (listener: (exit: { readonly exitCode: number }) => void) => void
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

export const spawnPty = Effect.fn('pty spawn')(function* (options: {
  readonly command: string
  readonly cwd: string
  readonly env: Readonly<Record<string, string>>
  readonly cols: number
  readonly rows: number
}) {
  const binding = yield* Effect.tryPromise({
    try: () => import('@lydell/node-pty'),
    catch: error =>
      new PtyUnavailable({
        message: `no terminal binding for this machine: ${messageOf(error)}`,
        hint: 'Run `pnpm install` so @lydell/node-pty ships its binary for this platform (darwin or linux), then open the terminal again.',
      }),
  })
  const pty = yield* Effect.try({
    try: () =>
      binding.spawn('/bin/sh', ['-c', options.command], {
        name: 'xterm-256color',
        cols: options.cols,
        rows: options.rows,
        cwd: options.cwd,
        env: { ...options.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' },
      }),
    catch: error =>
      new PtyUnavailable({ message: messageOf(error), hint: 'Check that the shell and the working directory exist, then open the terminal again.' }),
  })
  const opened: Pty = {
    pid: pty.pid,
    write: data => pty.write(data),
    resize: size => pty.resize(size.cols, size.rows),
    hangUp: () => pty.kill('SIGHUP'),
    onData: listener => void pty.onData(listener),
    onExit: listener => void pty.onExit(exit => listener({ exitCode: exit.exitCode })),
  }
  return opened
})
