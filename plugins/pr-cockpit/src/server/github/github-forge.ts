import { Effect } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { ForgeHost } from '../../domain/forge-repository.ts'
import type { ForgeStrategy } from '../../forge/forge.ts'
import { readGhAuthToken } from './gh-auth-token.ts'
import { makeGitHubHttpPort } from './github-http-port.ts'
import { makeGitHubImageDownload } from './github-image-download.ts'
import { makeGitHubStrategy } from './github-strategy.ts'

const fetch: typeof globalThis.fetch = (input, init) => globalThis.fetch(input, init)

/** The GitHub forge strategy the core still builds until the pr-cockpit-github plugin owns it. */
export const gitHubForgeStrategy: Effect.Effect<ForgeStrategy, never, ChildProcessSpawner.ChildProcessSpawner> = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const host = ForgeHost.make('github.com')
  const port = yield* makeGitHubHttpPort({ host, fetch, readToken: readGhAuthToken(spawner, host) })
  return yield* makeGitHubStrategy(port, yield* makeGitHubImageDownload({ fetch }))
})
