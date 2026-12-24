import { Host } from '@notrecode/host'
import { captureProcess } from '@notrecode/kernel/bounded-output'
import { RestartAsks } from '@notrecode/runtime'
import { type Duration, Effect, Option, Path, Schedule } from 'effect'
import { served } from './served.ts'

/** What a restart leaves in the log: the build it left, the one that serves now, and which shell asked. */

/** The commit of a source build, or the released version as it is. */
const shortVersion = (version: string | undefined) => (version === undefined ? 'unknown' : (/\(source ([\da-f]{8})/u.exec(version)?.[1] ?? version))

/**
 * The line the terminal that ran the old server keeps once its successor proved itself (owner 2026-12-11: a restart left
 * only "handed … to pid …" and "stopped …", so nothing said when the server came back nor on which build).
 */
const restartedLine = (input: { readonly at: number; readonly from: string | undefined; readonly to: string | undefined; readonly pid: string }) =>
  `restarted ${RestartAsks.clock(input.at)} · ${shortVersion(input.from)} → ${shortVersion(input.to)} · ${input.pid}`

/**
 * The version `pid` recorded as this home's server, waiting for its record for at most `within`. A successor that boots
 * slowly has not written it when the old server lets go, and the record then still names the old server: read without the
 * pid, a restart onto a new build was logged as one that changed nothing (2026-12-24).
 */
const versionServedBy = Effect.fn('restart successor version')(function* (options: {
  readonly home: string
  readonly pid: number
  readonly within: Duration.Input
}) {
  const record = yield* served
    .recorded(options.home)
    .pipe(
      Effect.map(Option.filter(found => found.pid === options.pid)),
      Effect.repeat({ schedule: Schedule.spaced('250 millis'), until: Option.isSome }),
      Effect.timeoutOption(options.within),
    )

  return Option.getOrUndefined(Option.flatten(record))?.version
})

/** The variables an agent's program leaves in every shell it starts. */
const agentMarks = ['NOTRE_AGENT_ID', 'NOTRE_RUN_ID', 'NOTRECODE_WORKSPACE_THREAD', 'AI_AGENT', 'CLAUDECODE', 'CODEX_THREAD_ID', 'CODEX_SANDBOX'] as const

/** The program that started this one, by name alone: a command line can carry a secret. */
const parentProcess = Effect.fn('restart asker parent')(
  function* (pid: number) {
    const ps = (args: ReadonlyArray<string>) =>
      captureProcess({ command: 'ps', args, timeout: '2 seconds', maxBytes: 4096 }).pipe(Effect.map(run => run.stdout.trim()))
    const parent = yield* ps(['-o', 'ppid=', '-p', String(pid)])
    if (!/^\d+$/u.test(parent)) return 'an unknown program'
    const name = yield* ps(['-o', 'comm=', '-p', parent])

    return `${name === '' ? 'an unknown program' : (name.split('/').at(-1) ?? name)} (pid ${parent})`
  },
  Effect.orElseSucceed(() => 'an unknown program'),
)

/**
 * Who ran a command that replaces the server: the command, its process and what started it. An agent's shell says so and
 * names its thread when it carries one, so it never reads as the person.
 */
const byThisCommand = Effect.fn('restart asker')(function* (command: string) {
  const host = yield* Host
  const path = yield* Path.Path
  const env = yield* host.env
  const agent = env['NOTRE_AGENT_ID']
  const thread = env['NOTRE_THREAD_ID'] ?? env['NOTRECODE_WORKSPACE_THREAD']
  const inAgentShell = agentMarks.some(name => (env[name] ?? '') !== '')
  const who = inAgentShell
    ? `, run in an agent's shell${agent === undefined ? '' : ` (${agent})`}, ${thread === undefined ? 'thread unknown' : `thread ${thread}`}`
    : ', run in a shell no agent marked'

  return `\`${command}\`${who}, in ${path.basename(path.resolve('.'))}, pid ${String(host.pid)}, started by ${yield* parentProcess(host.pid)}`
})

export const restartRecord = { shortVersion, restartedLine, versionServedBy, byThisCommand } as const
