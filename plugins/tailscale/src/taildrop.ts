import { dropChannelDeliver, DropFailure, dropTargets } from '@notrecode/drop/contracts'
import { contribute, type EachContribution } from '@notrecode/kernel/contribution'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { Effect } from 'effect'
import { Base64 } from 'effect/encoding'
import type { TailscaleCall, TailscaleOutput } from './cli.ts'
import type { TailscaleUnavailable } from './contracts.ts'

/**
 * Taildrop as drop's `taildrop` channel (share-drop.md §D2): `drop.targets` gains this tailnet's Taildrop hosts, and
 * `drop.channel.deliver` pipes the bytes to `tailscale file cp`. Drop authorizes, bounds and records the send; this
 * file only moves bytes. Both bind only while drop is loaded.
 */
const channel = 'taildrop'

/** Taildrop gets the drop's whole file at once: five minutes covers a large file on a slow peer. */
const sendTimeoutSeconds = 300

const stderrTail = 400

interface TaildropHost {
  readonly name: string
  readonly online: boolean
}

/**
 * `tailscale file cp --targets` prints one `ip<TAB>name[<TAB>detail]` line per host; a detail naming `offline` marks
 * it away. Anything else (a header, a warning, an empty line) is skipped rather than failing the whole list.
 */
const parseTargets = (stdout: string): ReadonlyArray<TaildropHost> =>
  stdout.split('\n').flatMap(line => {
    const [address, name, ...detail] = line.trim().split('\t')
    if (address === undefined || name === undefined || name.trim() === '' || !/^[0-9a-f.:]+$/iu.test(address)) return []
    return [{ name: name.trim(), online: !detail.join(' ').toLowerCase().includes('offline') }]
  })

const encoder = new TextEncoder()

export const taildropChannel = (options: {
  readonly runCli: (call: TailscaleCall) => Effect.Effect<TailscaleOutput, TailscaleUnavailable>
  readonly timeoutSeconds: number
}): ReadonlyArray<EachContribution> => {
  const hosts = options.runCli({ label: 'file targets', args: ['file', 'cp', '--targets'], timeoutSeconds: options.timeoutSeconds }).pipe(
    Effect.map(output => (output.exitCode === 0 ? parseTargets(output.stdout) : [])),
    // An unavailable tailscale adds no target: the drop panel keeps working, and `notre doctor` names the fix.
    Effect.orElseSucceed(() => []),
  )

  const deliver = (input: typeof dropChannelDeliver.input.Type) =>
    Effect.gen(function* () {
      const bytes = input.payload.kind === 'text' ? encoder.encode(input.payload.text) : yield* Effect.fromResult(Base64.decode(input.payload.base64))
      const name = input.payload.kind === 'text' ? `note-${input.id}.txt` : input.payload.name
      const output = yield* options.runCli({
        label: 'file cp',
        args: ['file', 'cp', '--name', name, '-', `${input.address}:`],
        stdin: bytes,
        timeoutSeconds: sendTimeoutSeconds,
      })
      if (output.exitCode !== 0) {
        const said = (output.stderr.trim() || output.stdout.trim() || 'no output').slice(-stderrTail)
        return yield* new DropFailure({
          reason: 'storage',
          message: `Taildrop to ${input.address} failed: ${said}`,
          hint: `Check that ${input.address} is online and accepts Taildrop (\`tailscale file cp --targets\`), then send again.`,
        })
      }

      return {}
    }).pipe(
      Effect.catchTags({
        TailscaleUnavailable: error => Effect.fail(new DropFailure({ reason: 'storage', message: error.message, hint: error.hint })),
        EncodingError: () => Effect.fail(new DropFailure({ reason: 'invalid', message: 'the file is not base64', hint: 'Send the file again.' })),
      }),
      Effect.withSpan('taildrop send', { attributes: { payloadKind: input.payload.kind } }),
    )

  return [
    whenLoaded(
      contribute(dropTargets).around({
        name: 'taildrop',
        wrap: next => input =>
          Effect.gen(function* () {
            const before = yield* next(input)
            const query = input.query?.toLowerCase()
            const found = (yield* hosts)
              .filter(host => query === undefined || host.name.toLowerCase().includes(query))
              .map(host => ({
                target: { kind: 'channel' as const, channel, address: host.name },
                label: `${host.name} · Taildrop`,
                online: host.online,
                secretCapable: false,
              }))

            return { targets: [...before.targets, ...found] }
          }),
      }),
    ),
    whenLoaded(contribute(dropChannelDeliver).impl({ name: 'taildrop', match: { keys: [channel] }, run: deliver })),
  ]
}
