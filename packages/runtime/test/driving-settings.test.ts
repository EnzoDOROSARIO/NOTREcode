import { assert, describe, it } from '@effect/vitest'
import { TrustError } from '@notrecode/runtime-contracts/services'
import { Effect, FileSystem, Path } from 'effect'
import { makeDrivingSettings } from '../src/driving-settings.ts'
import { mergeConfig } from '../src/index.ts'
import { platform, scratch } from './harness.ts'

const join = (...segments: ReadonlyArray<string>) => segments.join('/')
const resolve = (base: string, target: string) => (target.startsWith('/') ? target : `${base}/${target}`)

type ProjectFile = Parameters<typeof mergeConfig>[0]['projectFile'] | undefined

/** What a server booted in `project` says about `other`, whose `.notrecode/config.json` holds `file`. */
const asked = (options: {
  readonly file: ProjectFile
  readonly status?: 'trusted' | 'untrusted' | 'changed'
  readonly plugins?: ReadonlyArray<string>
  readonly hooks?: ReadonlyArray<string>
  readonly trustFails?: boolean
  readonly same?: boolean
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const dirs = yield* scratch
    const other = path.join(path.dirname(dirs.project), 'other')
    yield* fs.makeDirectory(other)
    const configOf = (project: string, projectFile: ProjectFile) =>
      mergeConfig({
        home: dirs.home,
        project,
        join,
        resolve,
        installation: { approvals: { mode: 'full-access' }, plugins: { builtin: { tools: { config: { sandbox: { mode: 'off' }, readRoots: ['/a'] } } } } },
        projectFile: projectFile ?? {},
      })
    const driving = yield* makeDrivingSettings({
      project: dirs.project,
      current: Effect.succeed(configOf(dirs.project, undefined)),
      trust: project =>
        options.trustFails === true
          ? Effect.fail(new TrustError({ reason: `${project}/.notrecode holds 513 files, above the 512-file limit`, hint: 'Remove generated files.' }))
          : Effect.succeed({
              project,
              status: options.status ?? 'trusted',
              source: 'default',
              fingerprint: 'f',
              trustedFingerprint: null,
              reaskOnChange: true,
              loads: {
                config: options.file === undefined ? null : { path: `${project}/.notrecode/config.json`, keys: [] },
                files: [],
                large: [],
                plugins: options.plugins ?? [],
                directories: [],
                hooks: options.hooks ?? [],
              },
              hint: null,
            }),
      load: project => Effect.succeed(configOf(project, options.file)),
    })

    return yield* driving.differs({ project: options.same === true ? dirs.project : other })
  }).pipe(Effect.scoped, Effect.provide(platform))

const why = (options: Parameters<typeof asked>[0]) => Effect.map(asked(options), difference => difference?.why)

describe('whether a process applies the settings of another project', () => {
  it.effect('it does when that project sets nothing, says the same, or is its own', () =>
    Effect.gen(function* () {
      assert.isUndefined(yield* asked({ file: undefined }))
      assert.isUndefined(yield* asked({ file: { approvals: { mode: 'full-access' } } }))
      // The same tool settings, written in another order.
      assert.isUndefined(yield* asked({ file: { plugins: { builtin: { tools: { config: { readRoots: ['/a'], sandbox: { mode: 'off' } } } } } } }))
      assert.isUndefined(yield* asked({ file: { approvals: { mode: 'ask' } }, same: true }))
      // Hooks of a project nobody trusts load nowhere.
      assert.isUndefined(yield* asked({ file: undefined, status: 'untrusted', hooks: ['.claude/settings.json'] }))
    }),
  )

  it.effect('it does not when approvals, a tool setting, trust or project code differ, or the check fails', () =>
    Effect.gen(function* () {
      assert.include(yield* why({ file: { approvals: { mode: 'ask' } } }), 'approvals.mode')
      assert.include(
        yield* why({ file: { plugins: { builtin: { tools: { config: { sandbox: { mode: 'enforce' }, readRoots: ['/a'] } } } } } }),
        'plugins.builtin.tools',
      )
      assert.include(yield* why({ file: { approvals: { mode: 'ask' } }, status: 'untrusted' }), 'not trusted')
      assert.include(yield* why({ file: { approvals: { mode: 'full-access' } }, status: 'changed' }), 'not trusted')
      assert.include(yield* why({ file: undefined, plugins: ['guard.ts'] }), 'plugins or hooks')
      assert.include(yield* why({ file: undefined, hooks: ['.claude/settings.json'] }), 'plugins or hooks')
      const unread = yield* asked({ file: undefined, trustFails: true })
      assert.isTrue(unread?.unread)
      assert.match(unread?.why ?? '', /^its settings could not be read: .* holds 513 files, above the 512-file limit\. Remove generated files\.$/u)
      assert.deepInclude(yield* asked({ file: { approvals: { mode: 'ask' } } }), { unread: false })
    }),
  )
})
