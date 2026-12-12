import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { secretServiceBackend } from '../src/secret-service.ts'

/**
 * What the probe reports for each state a session bus can be in: a login collection nobody unlocked, an unlock prompt
 * waiting on a user no one can reach, and a bus with no daemon owning `org.freedesktop.secrets` at all. CI can only stage
 * the last one; the other two are what a headless machine actually reports, and both must read as `locked` with the
 * unlock command, never as a usable keyring.
 *
 * Each state is a `secret-tool` the test writes, answering the search the way the real binary does, and the backend is
 * pointed at it by path: a probe reads the environment once (through `Config`), and another test file in this worker may
 * have read it first.
 */
const live = (name: string, stderr: string, check: (probe: { readonly state: string; readonly next: string | null; readonly location: string }) => void) =>
  it.live(
    name,
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-secret-tool-' })
        const binary = path.join(directory, 'secret-tool')
        yield* fs.writeFileString(binary, ['#!/bin/sh', `printf '%s\\n' '${stderr.replaceAll("'", "'\\''")}' >&2`, 'exit 1', ''].join('\n'))
        yield* fs.chmod(binary, 0o755)
        const backend = yield* secretServiceBackend({
          namespace: 'notrecode-test',
          binary,
          environment: { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus' },
        })
        check(yield* backend.probe)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    20_000,
  )

describe('the Secret Service probe', () => {
  live('a locked login collection is locked, with the unlock command', 'secret-tool: The collection is locked', probe => {
    assert.strictEqual(probe.state, 'locked')
    assert.include(String(probe.next), 'Unlock the login keyring')
  })

  live(
    'an unlock prompt nobody can answer is locked, never a usable keyring',
    'GDBus.Error:org.freedesktop.DBus.Error.NoReply: Message recipient disconnected from message bus without replying',
    probe => {
      assert.strictEqual(probe.state, 'locked')
      assert.include(String(probe.next), 'Unlock the login keyring')
    },
  )

  live(
    'a bus with no daemon owning org.freedesktop.secrets is unsupported, with the install step, never locked',
    'secret-tool: The name org.freedesktop.secrets was not provided by any .service files',
    probe => {
      assert.strictEqual(probe.state, 'unsupported')
      assert.include(String(probe.next), 'gnome-keyring')
      assert.notInclude(String(probe.next), 'Unlock')
    },
  )

  live('the same bus answering "was not found" is unsupported too', 'secret-tool: The name org.freedesktop.secrets was not found on the bus', probe =>
    assert.strictEqual(probe.state, 'unsupported'),
  )

  live('any other refusal is locked: a prompt that timed out is not a usable keyring', 'secret-tool: the operation timed out', probe => {
    assert.strictEqual(probe.state, 'locked')
  })

  it.live(
    'no session bus is unsupported before any binary is started',
    () =>
      Effect.gen(function* () {
        const backend = yield* secretServiceBackend({ namespace: 'notrecode-test', environment: {} })
        const probe = yield* backend.probe
        assert.strictEqual(probe.state, 'unsupported')
        assert.include(probe.location, 'no session bus')
        assert.include(String(probe.next), 'file backend')
      }).pipe(Effect.provide(NodeServices.layer)),
    20_000,
  )
})
