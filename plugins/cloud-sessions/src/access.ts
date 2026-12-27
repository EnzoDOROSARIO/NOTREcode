import { Kernel } from '@notrecode/kernel/kernel-service'
import type { Git } from '@notrecode/workspace/git'
import { Effect, Schema } from 'effect'
import { CloudSessionRefused } from './contracts.ts'

const key = 'cloud-sessions.verifiedAccess'
const settings = Schema.Struct({
  settings: Schema.Array(
    Schema.Struct({
      layers: Schema.Array(Schema.Struct({ source: Schema.String, value: Schema.Json })),
    }),
  ),
})
const decodeEntries = Schema.decodeUnknownEffect(Schema.Array(Schema.String))
const failure = () =>
  new CloudSessionRefused({
    message: 'The saved Codex access confirmations could not be read or updated.',
    hint: 'Check the installation setting with `notre config get cloud-sessions.verifiedAccess`.',
  })

/** Only this installation's personal confirmations count. A project cannot grant itself access. */
export const accessFor = Effect.fn('cloud access read')(function* (repository: string, environment: string, account: string) {
  const kernel = yield* Kernel
  const result = yield* kernel.invokeEncoded('config.get', { key }).pipe(Effect.flatMap(Schema.decodeUnknownEffect(settings)), Effect.mapError(failure))
  const row = result.settings[0]
  if (!row) return yield* failure()
  const value = row.layers.find(layer => layer.source === 'installation')?.value ?? []
  const entries = yield* decodeEntries(value).pipe(Effect.mapError(failure))
  const entry = `${repository} · ${environment} · ${account}`

  return {
    saved: entries.includes(entry),
    remember: kernel.invokeEncoded('config.set', { key, scope: 'installation', value: [...entries, entry] }).pipe(Effect.mapError(failure), Effect.asVoid),
  }
})

/** Never use a tracking ref as evidence. Run only after the person confirms the start. */
export const checkPublished = Effect.fn('cloud branch check')(function* (git: Git, cwd: string, branch: string, commit: string) {
  const ref = `refs/heads/${branch}`
  const result = yield* git
    .text(['ls-remote', 'origin', ref], {
      cwd,
      environment: {
        GIT_TERMINAL_PROMPT: '0',
        GIT_ASKPASS: 'false',
        GCM_INTERACTIVE: 'never',
        GIT_SSH_COMMAND: 'ssh -o BatchMode=yes',
      },
    })
    .pipe(
      Effect.timeout('15 seconds'),
      Effect.mapError(
        () =>
          new CloudSessionRefused({
            message: `The published branch ${branch} could not be read from origin.`,
            hint: 'Check your connection and noninteractive Git access to origin, then try again.',
          }),
      ),
    )
  if (!result) return yield* new CloudSessionRefused({ message: `Origin has no branch ${branch}.`, hint: 'Choose a clone of a published branch.' })
  if (result !== `${commit}\t${ref}`)
    return yield* new CloudSessionRefused({
      message: `The tip of ${branch} on origin differs from the local commit ${commit}.`,
      hint: 'Use a fresh disposable clone of the published branch.',
    })
})
