import { installationInfo } from '@maocode/federation/contracts'
import { runtimeInfo } from '@maocode/runtime'
import { Effect } from 'effect'
import { cliErrors } from '../errors.ts'
import { Output, render } from '../output.ts'
import { withCoreRuntime } from '../runtime.ts'

/**
 * Who local calls run as: the configured participant, this installation's federation did:key when federation is on,
 * and whether the project is trusted. Read-only apart from `installation.info` creating the installation key on first
 * use (the same as `mao federation id`).
 */
const show = () =>
  withCoreRuntime(
    ({ kernel, runtime }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const info = yield* kernel.invoke(runtimeInfo, {}).pipe(Effect.mapError(cliErrors.renderError))
        const federation = runtime.config.federation
        const installation = federation.enabled ? yield* kernel.invoke(installationInfo, {}).pipe(Effect.mapError(cliErrors.renderError)) : null
        const identity = {
          participant: info.participant,
          federation: { enabled: federation.enabled, did: installation?.did ?? null, url: installation?.url ?? null },
          project: info.project,
          trust: info.trust,
        }
        yield* render(
          identity,
          Effect.gen(function* () {
            yield* out.line(`participant ${info.participant.id} (${info.participant.kind})`)
            yield* out.line(
              installation === null
                ? 'federation  off · set "federation": { "enabled": true } in ~/.maocode/config.json to get a did:key'
                : `federation  ${installation.did} · ${installation.url}`,
            )
            yield* out.line(`project     ${info.project ?? '(none)'}`)
            if (info.trust !== null)
              yield* out.line(`trust       ${info.trust.status} (${info.trust.source})${info.trust.hint === null ? '' : ` · ${info.trust.hint}`}`)
          }),
        )
      }),
    { pluginLoad: 'off' },
  )

/** The identity command, grouped so the module has one export. */
export const identity = { show }
