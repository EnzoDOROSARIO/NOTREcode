import { Caller, type CallerShape, defineCliCommand, failure, Output, render } from '@maocode/cli-plugin'
import { Effect, Schema } from 'effect'
import { installationInfo } from '../contracts.ts'

/**
 * What `mao identity` reads of `runtime.info`: the participant local calls run as, the project and its trust report. The
 * rest of that answer (paths, plugin sources, boot time) is not this command's; a plugin cannot import `@maocode/runtime`
 * (the runtime depends on every built-in: a cycle), so it names the slice it decodes and nothing more.
 */
const RuntimeIdentity = Schema.Struct({
  participant: Schema.Struct({ id: Schema.String, kind: Schema.String }),
  project: Schema.NullOr(Schema.String),
  trust: Schema.NullOr(
    Schema.Struct({
      project: Schema.String,
      status: Schema.String,
      source: Schema.String,
      fingerprint: Schema.String,
      hint: Schema.NullOr(Schema.String),
    }),
  ),
})

/**
 * The federation side of the answer, or `null` when federation is off here. With the switch off this installation hosts
 * no federation plugin, so `installation.info` is not registered: an absence, not a failure — the identity line says
 * federation is off and names the command that turns it on. A wiring mistake raises anything else, and that surfaces.
 */
const installationOf = (caller: CallerShape) =>
  caller.invoke(installationInfo, {}).pipe(
    Effect.catchIf(
      error => error.code === 'not_found',
      () => Effect.succeed(null),
    ),
  )

/**
 * Who local calls run as: the configured participant, this installation's federation did:key when federation is on,
 * and whether the project is trusted. Read-only apart from `installation.info` creating the installation key on first
 * use (the same as `mao federation id`).
 */
const show = () =>
  Effect.gen(function* () {
    const caller = yield* Caller
    const out = yield* Output
    const info = yield* caller
      .invokeEncoded('runtime.info', {})
      .pipe(
        Effect.flatMap(output =>
          Schema.decodeUnknownEffect(RuntimeIdentity)(output).pipe(
            Effect.mapError(() =>
              failure('runtime.info answered a shape this command does not know', 'Update the CLI so its contracts match the runtime, then retry.'),
            ),
          ),
        ),
      )
    const installation = yield* installationOf(caller)
    yield* render(
      {
        participant: info.participant,
        federation: { enabled: installation !== null, did: installation?.did ?? null, url: installation?.url ?? null },
        project: info.project,
        trust: info.trust,
      },
      Effect.gen(function* () {
        yield* out.line(`participant ${info.participant.id} (${info.participant.kind})`)
        yield* out.line(
          installation === null
            ? 'federation  off · `mao config set federation.enabled true` to get a did:key'
            : `federation  ${installation.did} · ${installation.url}`,
        )
        yield* out.line(`project     ${info.project ?? '(none)'}`)
        if (info.trust !== null)
          yield* out.line(`trust       ${info.trust.status} (${info.trust.source})${info.trust.hint === null ? '' : ` · ${info.trust.hint}`}`)
      }),
    )
  })

export const identityCommand = defineCliCommand({
  args: Schema.Struct({}),
  flags: Schema.Struct({}),
  /**
   * The profile `mao identity` read: the core runtime alone, no plugin files (it reports what an installation is, not what
   * its plugins do).
   */
  prepare: () => Effect.succeed({ pluginLoad: 'off' as const, value: undefined }),
  run: () => show(),
})
