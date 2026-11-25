import { NodeServices } from '@effect/platform-node'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { type CliResult, recordOutput, runCliIn, scratch } from './harness.ts'

/**
 * Share links on the CLI channel: the generated `share-links` commands of `plugins/share-links`, recorded under
 * `apps/cli/artifacts/` with `MAOCODE_SCREENSHOTS=1`. A real token never reaches a recording: the `/share/<token>` lines
 * are replaced with `/share/<token>` before they are written.
 */
describe('mao share-links: read-only public links', () => {
  it.live(
    'enable the plugin, create a link for a thread, list it, revoke it',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* scratch
        const mao = (...args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })
        /** A share token is real: recordings and failure messages never keep one. */
        const withoutToken = (text: string) => text.replaceAll(/msl_[A-Za-z0-9_-]{40,}/gu, 'msl_<token>')
        const record = (name: string, args: ReadonlyArray<string>, result: CliResult) =>
          recordOutput({
            name,
            command: `mao ${args.map(arg => (arg.includes(' ') || arg.startsWith('[') ? `'${arg}'` : arg)).join(' ')}`.replaceAll(dirs.root, '<tmp>'),
            text: withoutToken(
              `${result.output}${result.failure === undefined ? '' : `error: ${result.failure.message}\nhint: ${result.failure.hint}\n[exit ${result.exitCode}]\n`}`,
            ),
            replace: [[dirs.root, '<tmp>']],
          })
        const step = (name: string, ...args: ReadonlyArray<string>) =>
          Effect.gen(function* () {
            const result = yield* mao(...args)
            assert.isTrue(result.success, `${args.join(' ')}\n${withoutToken(result.output)}${withoutToken(result.failure?.message ?? '')}`)
            yield* record(name, args, result)
            return result
          })

        yield* step('share-links-enable', 'plugins', 'enable', 'share-links')
        const thread = yield* step('share-links-thread', 'threads', 'new', 'Fix the login redirect')
        const threadId = thread.stdout.trim().split('\n')[0] ?? ''
        yield* step('share-links-message', 'threads', 'send', threadId, 'The redirect loops because the cookie path is wrong.')

        const created = yield* step('share-links-create', 'share-links', 'create', threadId)
        assert.include(created.output, '/share/msl_')
        assert.include(created.output, 'shown once')
        const token = created.output.match(/msl_[A-Za-z0-9_-]{40,}/u)?.[0] ?? ''
        assert.isTrue(token !== '', 'the created link carries its one-time token')

        const listed = yield* step('share-links-list', 'share-links', 'list')
        assert.notInclude(listed.output, token, 'listing never returns the token')
        const id = listed.output.match(/^([A-Za-z0-9_-]{16,})\s/m)?.[1] ?? ''
        assert.isTrue(id !== '', 'the list shows the share id the revoke takes')

        yield* step('share-links-revoke', 'share-links', 'revoke', id, '--yes')
        const after = yield* step('share-links-list-after', 'share-links', 'list')
        assert.notInclude(after.output, id, 'a revoked link is not listed as active')
        assert.include(after.output, 'no share link')
        const revoked = yield* step('share-links-list-revoked', 'share-links', 'list', '--all')
        assert.include(revoked.output, id, '--all lists the revoked link')
        assert.notInclude(revoked.output, token)

        // The generated page is not the CLI's job; the recording only proves the commands exist and never print a token.
        assert.notInclude(yield* fs.readFileString(path.join(dirs.home, 'config.json')).pipe(Effect.orElseSucceed(() => '')), token)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Eight commands, each booting the CLI runtime in-process with the share plugin's migrations.
    60_000,
  )
})
