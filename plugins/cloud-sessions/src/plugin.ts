import { accountsList } from '@notrecode/ai-accounts/contracts'
import { harnessVersions } from '@notrecode/ai-accounts/version-contract'
import { contribute } from '@notrecode/kernel/contribution'
import { CallerGrant, callerIsPerson, callerRootedAtOwner } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { exposeTools } from '@notrecode/runtime-contracts/exposure'
import { insideRoot, makeResolver } from '@notrecode/tools-core/workspace'
import { makeGit } from '@notrecode/workspace/git'
import { Effect, FileSystem, Path } from 'effect'
import { readCodeState } from './code-state.ts'
import { CloudPreviewFailed, cloudPreview, type CloudProvider } from './contracts.ts'
import { previewOf } from './providers.ts'

const exposures = exposeTools({
  name: 'cloud-sessions',
  entries: [
    {
      _tag: 'Tool',
      operation: cloudPreview.id,
      title: 'Preview a cloud session',
      readOnly: true,
      cli: { path: ['cloud', 'preview'], capabilities: ['ai-accounts'] },
      render: {
        _tag: 'Text',
        lines: [
          '{code.root}[[ · {code.branch}]][[ · {code.commit}]]',
          { status: '{code.unpushedCommits} commit(s) not pushed · {code.changed.total} file(s) not committed · nothing was started or uploaded' },
          { each: 'code.changed.files', lines: ['  {path}{untracked|yes: · new, not in git}{looksSecret|yes: · looks like a key}'] },
          { status: '[[  and {code.changed.more} more not committed]]' },
          { status: '{code.trackedSecrets.total} file(s) in git look like a key · {code.branches.total} branch(es)' },
          { each: 'code.trackedSecrets.names', lines: ['  {.} · in git, looks like a key'] },
          { status: '[[  and {code.trackedSecrets.more} more in git that look like a key]]' },
          {
            each: 'providers',
            lines: [
              '',
              '{provider}[[ {cli.version}]] · cloud flags: {cli.supports} · upload of the repository: {upload}',
              { status: '{cli.detail}' },
              'Works on: {works}',
              { each: 'accounts', lines: ['account {account} · signed in: {signedIn}[[ · plan {plan}]] · plan listed for cloud: {planListed}'] },
              { status: '[[{accountsDetail}]]' },
              {
                each: 'leaves',
                lines: [
                  'leaves this machine ({when}): {what}[[ ({names.total})]]',
                  { each: 'names.names', lines: ['  {.}'] },
                  { status: '[[  and {names.more} more]]' },
                ],
              },
              { each: 'warnings', lines: ['! {.}'] },
              { each: 'unknown', lines: ['? {.}'] },
              { each: 'actions', lines: [{ status: '{action} ({how}): {detail}' }] },
            ],
          },
        ],
      },
    },
  ],
})

/** `cloud.preview`. It runs git and `<cli> --version` on this machine; no provider is asked anything. */
export const cloudSessionsPlugin = (options: { readonly expose?: boolean } = {}) =>
  definePlugin({
    id: 'cloud-sessions',
    version: '0.1.0',
    operations: [cloudPreview],
    setup: Effect.gen(function* () {
      const git = yield* makeGit()
      const path = yield* Path.Path
      const files = yield* Effect.context<FileSystem.FileSystem | Path.Path>()
      const resolveInWorkspace = yield* makeResolver

      /** Only the owner, acting for themselves, names any folder; everyone else, an MCP client included, reads the workspace. */
      const readCode = Effect.fn('cloud preview code')(function* (folder: string) {
        const trusted = (yield* callerIsPerson) && (yield* callerRootedAtOwner)
        if (trusted && path.isAbsolute(folder)) return yield* readCodeState(git, path.normalize(folder))

        const resolved = yield* resolveInWorkspace(folder).pipe(
          Effect.mapError(
            () =>
              new CloudPreviewFailed({
                message: `${folder} is not a folder of this workspace.`,
                hint: 'Pass a folder inside the workspace, or run `notre cloud preview --path <absolute folder>` yourself.',
              }),
          ),
        )
        const code = yield* readCodeState(git, resolved.absolute)
        if (!trusted && insideRoot(path, resolved.root, code.root) === undefined)
          return yield* new CloudPreviewFailed({
            message: 'The repository is larger than this workspace, so its files are not listed here.',
            hint: 'Ask the person to run `notre cloud preview --path <repository>`.',
          })

        return code
      })

      interface OptionalRead<A> {
        readonly value: A | null
        readonly detail: string | null
      }

      /** A plugin that is off, or a read this caller has no right to, is an unknown with its reason, never an empty list. */
      const optional = <A, E, R>(id: string, read: Effect.Effect<A, E, R>) =>
        Effect.gen(function* () {
          const grant = yield* CallerGrant
          if (grant !== undefined && !grant.has(id)) return { value: null, detail: `You have no access to \`${id}\`, so this is unknown.` }
          return yield* read.pipe(
            Effect.map((value): OptionalRead<A> => ({ value, detail: null })),
            Effect.catch(() =>
              Effect.succeed({ value: null, detail: `\`${id}\` did not answer, so this is unknown: check that the ai-accounts plugin is on.` }),
            ),
          )
        })

      const contributions = [
        contribute(cloudPreview).impl({
          name: 'local-reads',
          run: input =>
            Effect.gen(function* () {
              const kernel = yield* Kernel
              const code = yield* readCode(input.path ?? '.').pipe(
                Effect.catchTag('GitCommandFailed', error =>
                  Effect.fail(new CloudPreviewFailed({ message: `\`${error.command}\` failed.`, hint: error.hint })),
                ),
              )
              const accounts = yield* optional(accountsList.id, kernel.invoke(accountsList, {}))
              const versions = yield* optional(harnessVersions.id, kernel.invoke(harnessVersions, {}))
              const providers: ReadonlyArray<CloudProvider> = input.provider === undefined ? ['codex', 'claude'] : [input.provider]

              return {
                code,
                providers: providers.map(provider => {
                  const row = versions.value?.find(each => each.provider === provider)
                  return previewOf(provider, code, {
                    version: row?.version ?? null,
                    versionDetail: row?.hint ?? versions.detail,
                    accounts: accounts.value,
                    accountsDetail: accounts.detail,
                  })
                }),
              }
            }).pipe(Effect.provideContext(files)),
        }),
      ]
      return options.expose === false ? contributions : [...contributions, whenLoaded(exposures)]
    }),
  })
