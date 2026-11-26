import { loadInstallation, runtimePaths } from '@maocode/runtime'
import { Effect } from 'effect'
import { cliErrors } from './errors.ts'

/**
 * The one refusal every federation command gives when the switch is off. It names this installation's own home (so it is
 * right under `MAOCODE_HOME`, not a hardcoded `~/.maocode`), the one command that turns federation on, and how the other
 * person gets the id `--with` wants: QA 2026-11-26, C4.2 named `~/.maocode/config.json` and stopped there.
 */
export const federationOff = (home: string) =>
  cliErrors.failure(
    'federation is not enabled in this installation',
    `Turn it on with \`mao config set federation.enabled true\` (this installation's home: ${home}), then \`mao serve\` so the other installation can reach you. That teammate gets their id from \`mao federation id\` on their machine; pass it as \`--with\`.`,
  )

/** Where federation turns on: the installation home this process resolves, read without booting a runtime. */
export const federationHome = Effect.gen(function* () {
  const paths = yield* runtimePaths({ project: null }).pipe(Effect.mapError(cliErrors.renderError))
  const installation = yield* loadInstallation({ home: paths.home }).pipe(Effect.mapError(cliErrors.renderError))
  return { home: paths.home, enabled: installation.value.federation?.enabled === true }
})
