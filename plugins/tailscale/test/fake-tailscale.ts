import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, FileSystem, Path } from 'effect'

/**
 * A fake `tailscale` on disk: a `/bin/sh` script in a scratch directory, written the way a real one answers, so the
 * plugin spawns a real child through `effect/process` and nothing is mocked. Every call appends its argv to a log the
 * test reads back; stdin (a Taildrop send) lands in `stdin.bin`, so a test proves the name and the bytes.
 *
 * Fixtures are synthetic (`box-a.tail0000.ts.net`, `100.64.0.x`) and never the owner's tailnet.
 */
export interface FakeTailscaleOptions {
  /** What `status --json` prints. Omitted: the script prints nothing and exits 0. */
  readonly status?: string | undefined
  /** What `serve status --json` prints. */
  readonly serveStatus?: string | undefined
  /** What `file cp --targets` prints. */
  readonly fileTargets?: string | undefined
  /** What `serve --bg` prints: Tailscale's own "Available on the internet" report. */
  readonly serveStart?: string | undefined
  /** One argv fragment to fail on, with what it writes and its exit code: a refused serve, a Taildrop the peer rejects. */
  readonly failOn?: { readonly match: string; readonly exitCode: number; readonly stderr: string } | undefined
}

export interface FakeTailscale {
  /** The program path: what `tailscale.binary` points at, PATH untouched. */
  readonly binary: string
  /** Every argv the plugin ran, one token list per call. */
  readonly calls: Effect.Effect<ReadonlyArray<ReadonlyArray<string>>>
  /** The bytes the last stdin-carrying call received. */
  readonly stdin: Effect.Effect<string>
  /** Replace what `serve status --json` prints from now on: the entry a started serve left in tailscaled. */
  readonly setServeStatus: (json: string) => Effect.Effect<void>
}

const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`

export const fakeTailscale = (options: FakeTailscaleOptions = {}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-tailscale-' })
    const file = (name: string, body: string) => fs.writeFileString(path.join(root, name), body)
    yield* file('status.json', options.status ?? '{}')
    yield* file('serve-status.json', options.serveStatus ?? '{}')
    yield* file('file-targets.txt', options.fileTargets ?? '')
    const log = path.join(root, 'calls.log')
    const stdin = path.join(root, 'stdin.bin')
    const failure = options.failOn
    const script = [
      '#!/bin/sh',
      `printf '%s\\n' "$*" >> ${quote(log)}`,
      ...(failure === undefined
        ? []
        : [`case "$*" in`, `  *${quote(` ${failure.match} `)}*) printf '%s\\n' ${quote(failure.stderr)} >&2; exit ${failure.exitCode};;`, 'esac']),
      // A Taildrop send pipes the file on stdin, named by `--name`: keep every byte.
      'if [ "$1" = "file" ] && [ "$2" = "cp" ] && [ "$3" = "--name" ]; then',
      `  /bin/cat > ${quote(stdin)}`,
      '  exit 0',
      'fi',
      'case "$*" in',
      `  'status --json') /bin/cat ${quote(path.join(root, 'status.json'))} ;;`,
      `  'serve status --json') /bin/cat ${quote(path.join(root, 'serve-status.json'))} ;;`,
      `  'file cp --targets') /bin/cat ${quote(path.join(root, 'file-targets.txt'))} ;;`,
      `  'serve --bg --yes '*) printf '%s\\n' ${quote(options.serveStart ?? 'Available on the internet:\\nhttps://box-a.tail0000.ts.net')} ;;`,
      `  'serve --https='*' off') printf '%s\\n' 'Serve is not running' ;;`,
      '  *) : ;;',
      'esac',
      'exit 0',
      '',
    ].join('\n')
    const binary = path.join(root, 'tailscale')
    yield* fs.writeFileString(binary, script)
    yield* fs.chmod(binary, 0o755)

    return {
      binary,
      calls: Effect.map(fs.readFileString(log).pipe(Effect.orElseSucceed(() => '')), text =>
        text
          .split('\n')
          .filter(line => line.trim() !== '')
          .map(line => line.split(' ')),
      ),
      stdin: fs.readFileString(stdin).pipe(Effect.orElseSucceed(() => '')),
      setServeStatus: json => fs.writeFileString(path.join(root, 'serve-status.json'), json).pipe(Effect.orDie),
    } satisfies FakeTailscale
  }).pipe(Effect.provide(NodeServices.layer))
