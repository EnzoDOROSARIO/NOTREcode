import { Effect, Option, Runtime, Schema } from 'effect'

export class UsageError extends Schema.TaggedError<UsageError>()('UsageError', { message: Schema.String, hint: Schema.String }) {
  override readonly [Runtime.errorExitCode] = 2
  override readonly [Runtime.errorReported] = false
}

export interface Parsed {
  readonly command: string | undefined
  readonly flags: ReadonlyMap<string, string>
  readonly clicks: ReadonlyArray<string>
  readonly switches: ReadonlySet<string>
  readonly rest: ReadonlyArray<string>
}

export const usage = `node verification/src/scratch/main.ts <command> [flags]

One scripted scratch maocode instance: web + kernel on --port 0, its own MAOCODE_HOME, the scripted model (no tokens).

  smoke [--evidence <dir>] [--turns <file>] [--url <url> --token secret:ALIAS]
                                           up → doctor → drive CLI and web → screenshots → down; the skill's own proof.
                                           With --url: doctor the remote installation, create a thread over HTTP, capture
                                           desktop + phone, archive it; nothing is started or torn down there
  up [--evidence <dir>] [--turns <file>]  start one; prints its --dir and URL (state in <dir>/state.json, mode 600)
  doctor --dir <dir>                       read-only health: process group, page, home, scripted model
  mao --dir <dir> -- <mao args…>           run the real CLI on the scratch home; appended to <evidence>/cli.txt
  shot --dir <dir> --name <n> [--at /path] [--expect <text>] [--click <text>] [--phone-tap <button>]
                                           [--viewport desktop|phone|both]
                                           full-page screenshots <evidence>/<n>-<viewport>.png;
                                           --click opens what that text names first (a sidebar thread, so its timeline is shown);
                                           --phone-tap Threads opens the phone's thread list first
  shot --dir <dir> --feature <plugin>/<id> [--update]
                                           walk the feature's \`reach\` (at/expect/phoneTap) at both viewports, name the
                                           pair <plugin>-<id>; --update copies it onto the feature's screenshot proof
  shot --url <url> --token secret:ALIAS …  drive an already-running \`mao serve\` on another machine (e.g. over Tailscale):
                                           --name/--feature, --at, --expect, --click, --phone-tap and --viewport work as above.
                                           The remote web page is used as is when it serves the app; otherwise the repo's
                                           web app is served locally against that transport. The token is read from
                                           $MAOCODE_SECRET_<ALIAS> and never printed
  down --dir <dir> [--dry-run]             stop its process group, delete the scratch dir, prove nothing is left
  map --check [--registry <ops.json>]      fail when the feature map and the operation registry drift (every built-in on:
                                           \`mao ops --json\` + \`tools.list {scope: all}\`; --registry reads a saved listing,
                                           --registry-out saves the one it used)

--dir defaults to $MAOCODE_VERIFY_DIR. --json prints the result as JSON. Evidence defaults to verification/results/scratch/<time>/.
--turns <file> replays that JSON array of turns instead of the default scripted replies, so a {"toolCalls": […]} turn draws a real tool row.
--url only drives a remote installation: it is refused by up, down, doctor, mao, map and processes, which own a local scratch instance.`

const valued = new Set([
  '--dir',
  '--evidence',
  '--name',
  '--at',
  '--expect',
  '--click',
  '--phone-tap',
  '--viewport',
  '--feature',
  '--registry',
  '--registry-out',
  '--ready-timeout-ms',
  '--turns',
  '--url',
  '--token',
])
const switched = new Set(['--json', '--dry-run', '--check', '--update', '--help'])

/** Commands that own a local scratch instance and have no remote equivalent. */
const localOnlyCommands: ReadonlySet<string> = new Set(['up', 'down', 'doctor', 'mao', 'map', 'processes'])

/** `<plugin>/<id>` as `--feature` takes it: the slash is the whole shape, and a bare id is the mistake to name. */
export const splitFeature = (value: string) => {
  const slash = value.indexOf('/')
  if (slash <= 0 || slash === value.length - 1) return Option.none<readonly [string, string]>()
  return Option.some([value.slice(0, slash), value.slice(slash + 1)] as const)
}

export const parse = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const flags = new Map<string, string>()
    const clicks: string[] = []
    const switches = new Set<string>()
    const separator = args.indexOf('--')
    const head = separator === -1 ? args : args.slice(0, separator)
    const rest = separator === -1 ? [] : args.slice(separator + 1)
    let command: string | undefined
    for (let index = 0; index < head.length; index++) {
      const arg = head[index] ?? ''
      if (valued.has(arg)) {
        const value = head[++index]
        if (value === undefined) return yield* new UsageError({ message: `${arg} needs a value`, hint: usage })
        if (arg === '--click') clicks.push(value)
        else flags.set(arg, value)
      } else if (switched.has(arg) || arg === '-h') switches.add(arg === '-h' ? '--help' : arg)
      else if (command === undefined && !arg.startsWith('-')) command = arg
      else return yield* new UsageError({ message: `unknown argument ${arg}`, hint: usage })
    }
    const feature = flags.get('--feature')
    if (feature !== undefined && Option.isNone(splitFeature(feature)))
      return yield* new UsageError({
        message: `--feature ${feature} is not <plugin>/<id>`,
        hint: 'Pass --feature <plugin>/<id>, like --feature backlog/board: the part before the slash is its features.json `plugin`, the part after is the feature `id`.',
      })
    const url = flags.get('--url')
    const token = flags.get('--token')
    if (url !== undefined && command !== undefined) {
      if (localOnlyCommands.has(command))
        return yield* new UsageError({
          message: `${command} only applies to a local scratch instance, so it refuses --url`,
          hint: 'Pass --url to `smoke` or `shot` to drive a remote `mao serve`; up, down, doctor, mao and map own the local instance (drop --url for it).',
        })
      if (command !== 'smoke' && command !== 'shot')
        return yield* new UsageError({
          message: `${command} has no remote mode, so it refuses --url`,
          hint: 'Pass --url to `smoke` or `shot`; every other command owns a local scratch instance.',
        })
    }
    if (token !== undefined && url === undefined)
      return yield* new UsageError({
        message: '--token only authenticates a remote installation',
        hint: 'Pass --token secret:ALIAS together with --url <url>; export MAOCODE_SECRET_ALIAS with a token from the remote server’s server.tokens. A local scratch instance needs no token.',
      })
    return { command, flags, clicks, switches, rest } satisfies Parsed
  })
