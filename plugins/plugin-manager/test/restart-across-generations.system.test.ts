import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { serveRestart } from '@notrecode/runtime-contracts/serve-restart'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'
import { makeNodeHttpServer } from '@notrecode/transport'
import { Deferred, Effect, FileSystem, Option, Path, Queue } from 'effect'
import { HttpServer, HttpServerResponse } from 'effect/http'
import { TestClock } from 'effect/testing'
import { installationFetchUpdates, installationUpdate, installationUpdates } from '../src/contracts.ts'
import { Sources } from '../src/sources.ts'
import { scratch, session } from './harness.ts'

/**
 * A `--hot` server rebuilds the web app when a land changes kernel code, and that build retires the generation the
 * update runs in before the update ends: the server never restarted (measured 2026-12-23 with a page open). Here the
 * land's own build step asks for that reload and waits for it, so the generation is always retired in mid-update.
 */

const git = (cwd: string, ...args: ReadonlyArray<string>) =>
  Sources.runCommand({
    command: 'git',
    args: ['-c', 'user.name=Ada', '-c', 'user.email=ada@example.invalid', '-c', 'commit.gpgsign=false', ...args],
    cwd,
    hint: 'git is required for this test',
  })

/** A server one kernel land behind, whose build step reloads the kernel, and the restarts it asked for. */
const serverBehind = (autoRestartOn: 'update' | 'land') =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const { root, home } = yield* scratch
    const origin = path.join(root, 'origin')
    const checkout = path.join(root, 'checkout')
    const booted = yield* Deferred.make<Kernel['Service']>()
    const http = yield* makeNodeHttpServer({ port: 0, host: '127.0.0.1' })
    yield* http.serve(
      Effect.gen(function* () {
        const kernel = yield* Deferred.await(booted)
        yield* Effect.orDie(kernel.refresh())

        return HttpServerResponse.empty()
      }),
    )
    const land = (text: string) =>
      Effect.gen(function* () {
        yield* fs.makeDirectory(path.join(origin, 'packages', 'kernel', 'src'), { recursive: true })
        yield* fs.makeDirectory(path.join(origin, 'apps', 'cli'), { recursive: true })
        yield* fs.writeFileString(path.join(origin, 'packages', 'kernel', 'src', 'kernel.ts'), `// ${text}\n`)
        yield* fs.writeFileString(path.join(origin, 'apps', 'cli', 'build.ts'), `await fetch('${HttpServer.formatAddress(http.address)}')\n`)
        yield* git(origin, 'add', '.')
        yield* git(origin, 'commit', '--quiet', '-m', `feat: ${text}`)
      })
    yield* fs.makeDirectory(origin)
    yield* git(origin, 'init', '--quiet', '--initial-branch=main')
    yield* land('first')
    yield* git(root, 'clone', '--quiet', origin, checkout)
    yield* land('second')
    yield* fs.makeDirectory(home, { recursive: true })
    const updates = { checkout, autoRestart: 'immediately', autoRestartOn, batchSeconds: 0, minimumUptimeMinutes: 0 }
    yield* fs.writeFileString(path.join(home, 'config.json'), JSON.stringify({ plugins: { builtin: { 'plugin-manager': { config: { updates } } } } }))

    const restarts = yield* Queue.unbounded<{ readonly by: string; readonly reason: string | undefined }>()
    const server = definePlugin({
      id: 'fixture-server',
      version: '1.0.0',
      setup: Effect.succeed([
        contribute(serveRestart).around({
          name: 'count',
          wrap:
            () =>
            ({ reason }) =>
              Effect.gen(function* () {
                const { participant } = yield* CurrentInvocation
                yield* Queue.offer(restarts, { by: `${participant.kind} ${participant.id}`, reason })

                return { previousPid: 1, nextPid: 2, url: 'http://localhost', log: 'none' }
              }),
        }),
      ]),
    })

    return { home, booted, restarts, profile: { plugins: [server] } }
  })

describe('the restart after an update', () => {
  it.live(
    'runs once when a reload retires the generation a called update runs in',
    () =>
      Effect.gen(function* () {
        const { home, booted, restarts, profile } = yield* serverBehind('update')
        yield* session({
          home,
          profile,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            yield* Deferred.succeed(booted, kernel)
            yield* kernel.invoke(installationFetchUpdates, {})
            const applied = yield* kernel.invoke(installationUpdate, { confirm: true })
            assert.strictEqual(applied.problem, null)
            const asked = yield* Queue.take(restarts).pipe(Effect.timeout('8 seconds'))
            assert.deepStrictEqual(
              asked,
              { by: 'service automatic-updater', reason: `the checkout moved to ${applied.to}` },
              'the server restarts itself, no person did',
            )
            // The generation after the restart started finds the same land and leaves it alone.
            yield* kernel.refresh()
            assert.isTrue(Option.isNone(yield* Queue.take(restarts).pipe(Effect.timeout('1 second'), Effect.option)))
          }),
        })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  )

  it.effect(
    'runs when a reload retires the generation that follows a land by itself, and the update still ends',
    () =>
      Effect.gen(function* () {
        const { home, booted, restarts, profile } = yield* serverBehind('land')
        yield* TestClock.setTime(WallClock.currentTimeMillis())
        yield* session({
          home,
          profile,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            yield* Deferred.succeed(booted, kernel)
            yield* TestClock.adjust('3 minutes')
            yield* Queue.take(restarts)
            assert.strictEqual((yield* kernel.invoke(installationUpdates, {})).behind, 0)
          }),
        })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // A real clone, fetch and build step; 25 s is the bound of a lost restart, which has no signal of its own.
    25_000,
  )
})
