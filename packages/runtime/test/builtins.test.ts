import { assert, describe, it } from '@effect/vitest'
import { inboxCounts, inboxList, notificationsSend } from '@maocode/inbox/contracts'
import { uiContributions, uiModule } from '@maocode/docklayout/contracts'
import { Kernel } from '@maocode/kernel'
import { runsStart } from '@maocode/runs'
import { threadsCreate } from '@maocode/threads/contracts'
import { Effect, Layer, Option, Schema } from 'effect'
import { builtinPlugins, local, operationsExplain, type ProfileOptions, type Runtime, runtimeInfo } from '../src/index.ts'
import { environment, platform, scratch, shoutPlugin } from './harness.ts'

const session = <A, E>(options: { readonly home: string; readonly profile?: ProfileOptions; readonly use: Effect.Effect<A, E, Kernel | Runtime> }) =>
  options.use.pipe(Effect.provide(local(options.profile).pipe(Layer.provide(environment({ MAOCODE_HOME: options.home })))))

const isPresent = (id: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    return Option.isSome(yield* Effect.option(kernel.operation(id)))
  })

describe('built-in plugins', () => {
  it.live('the inbox is on by default and loads after threads and runs, whose operations it observes', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session({
        home: dirs.home,
        profile: { project: dirs.project, pluginLoad: 'off' },
        use: Effect.gen(function* () {
          const kernel = yield* Kernel
          const ids = (yield* kernel.invoke(runtimeInfo, {})).plugins.builtin
          assert.deepStrictEqual(ids, [
            'threads',
            'runs',
            'inbox',
            'mcp',
            'usage',
            'decisions',
            'health',
            'triggers',
            'delegation',
            'goals',
            'handoff',
            'reviews',
            'agent-mail',
            'skills',
            'web-tools',
            'artifacts',
            'backup',
            'doctor',
            'presence',
            'docklayout',
            'webmcp',
            'web',
            'compositions',
            'agent-plan',
            'self-improve',
            'agent-presets',
          ])
          assert.isAbove(ids.indexOf('inbox'), ids.indexOf('threads'))
          assert.isAbove(ids.indexOf('inbox'), ids.indexOf('runs'))

          // Live storage: a notification for the local participant lands in its inbox and its counts.
          yield* kernel.invoke(notificationsSend, { participant: { id: 'local', kind: 'human', installation: null }, title: 'Build done', body: 'green' })
          const listed = yield* kernel.invoke(inboxList, {})
          assert.deepStrictEqual(
            listed.items.map(item => [item.kind, item.title]),
            [['notification', 'Build done']],
          )
          assert.strictEqual((yield* kernel.invoke(inboxCounts, {})).unread, 1)

          // Desktop notifications stay off: nothing but the inbox's own default observes the delivery point.
          const plan = yield* kernel.invoke(operationsExplain, { operation: 'notifications.deliver' })
          assert.notInclude(JSON.stringify(plan), 'desktop-notifications')
        }),
      })
    }).pipe(Effect.provide(platform)),
  )

  it.live("serves a built-in plugin's ui/ folder through ui.module (members' sandboxed settings page)", () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* dirs.writeJson(dirs.installationFile, { plugins: { builtin: { members: { enabled: true } } } })
      yield* session({
        home: dirs.home,
        profile: { project: dirs.project, pluginLoad: 'off' },
        use: Effect.gen(function* () {
          const kernel = yield* Kernel
          const served = yield* kernel.invoke(uiModule, { plugin: 'members', path: 'ui/settings.html' })
          assert.strictEqual(served.contentType, 'text/html')
          assert.include(served.source, '<')
          const entries = yield* kernel.invoke(uiContributions, { slot: 'settings.sections' })
          assert.include(
            entries.map(entry => entry.id),
            'members.settings',
          )
        }),
      })
    }).pipe(Effect.provide(platform)),
  )

  it.live('installation config turns the inbox off, or turns desktop notifications on', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* dirs.writeJson(dirs.installationFile, { plugins: { builtin: { inbox: { enabled: false } } } })
      yield* session({
        home: dirs.home,
        profile: { project: dirs.project, pluginLoad: 'off' },
        use: Effect.gen(function* () {
          const kernel = yield* Kernel
          assert.notInclude((yield* kernel.invoke(runtimeInfo, {})).plugins.builtin, 'inbox')
          assert.isFalse(yield* isPresent('inbox.list'))
        }),
      })

      yield* dirs.writeJson(dirs.installationFile, {
        plugins: { builtin: { inbox: { config: { desktopNotifications: { enabled: true, command: '/usr/bin/true' } } } } },
      })
      yield* session({
        home: dirs.home,
        profile: { project: dirs.project, pluginLoad: 'off' },
        use: Effect.gen(function* () {
          const kernel = yield* Kernel
          assert.isTrue(yield* isPresent('inbox.list'))
          const plan = yield* kernel.invoke(operationsExplain, { operation: 'notifications.deliver' })
          assert.include(JSON.stringify(plan), 'desktop-notifications')
        }),
      })
    }).pipe(Effect.provide(platform)),
  )

  it.live('a runtime closing right after a run finishes still records its inbox row (the detached taps drain first)', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const profile: ProfileOptions = { project: dirs.project, pluginLoad: 'off', plugins: [shoutPlugin({ hold: Effect.void, executed: () => Effect.void })] }
      const runId = yield* session({
        home: dirs.home,
        profile,
        use: Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'shout' })
          // The last call of the process: the runtime closes as soon as it returns.
          return (yield* kernel.invoke(runsStart, { kind: 'fixture.shout', input: { words: ['a'] }, threadId: thread.id })).runId
        }),
      })
      const items = yield* session({
        home: dirs.home,
        profile,
        use: Effect.gen(function* () {
          return yield* (yield* Kernel).invoke(inboxList, {})
        }),
      })
      assert.deepStrictEqual(
        items.items.map(item => [item.kind, item.runId]),
        [['finished', runId]],
      )
    }).pipe(Effect.provide(platform)),
  )

  it.live('an unknown inbox config key fails the boot with the key to fix', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* dirs.writeJson(dirs.installationFile, { plugins: { builtin: { inbox: { config: { popups: true } } } } })
      const failure = yield* Effect.flip(session({ home: dirs.home, profile: { project: dirs.project, pluginLoad: 'off' }, use: Effect.void }))
      assert.include(String(failure), 'plugins.builtin.inbox.config is invalid')
    }).pipe(Effect.provide(platform)),
  )

  it.effect('the threads built-in decodes its auto-archive settings and rejects a non-boolean switch', () =>
    Effect.gen(function* () {
      const threads = builtinPlugins.find(entry => entry.id === 'threads')
      assert.isDefined(threads)
      if (threads?.configSchema === undefined) return
      const decode = Schema.decodeUnknownEffect(threads.configSchema)
      assert.deepStrictEqual(yield* decode({ autoArchive: false }), { autoArchive: false })
      assert.deepStrictEqual(yield* decode({ settleAfterHours: 48, archiveAfterDays: 14, sweepEveryMinutes: 15 }), {
        settleAfterHours: 48,
        archiveAfterDays: 14,
        sweepEveryMinutes: 15,
      })
      assert.strictEqual((yield* Effect.flip(decode({ autoArchive: 'no' })))._tag, 'SchemaError')
    }),
  )
})
