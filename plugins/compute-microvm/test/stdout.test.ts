import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { MicrovmScripts } from '../src/index.ts'

/**
 * The MMDS document a Firecracker machine's guest init reads, as the microVM system test's fake host
 * (`plugins/compute-microvm/test/microvm.system.test.ts`) parses it: `IFS= read -r doc < mmds.json` takes the first line, and
 * `field()` cuts a value out as `${doc#*"<key>":"}` followed by `${value%%"*}` — so every value the fake reads must be
 * a quoted string on one line, `slots` included. A document the reader cannot cut gives the guest an empty or wrong
 * argument instead of a failure, and the only symptom is `worker vm-1 did not join`, thirty seconds later.
 *
 * The test renders the real `startFirecracker` script, runs the `printf` that builds the document (its right of the
 * pipe PUTs it to curl, which a unit test does not need), and reads the bytes back with that reader.
 */
const guest = {
  machineId: 'vm-1',
  coordinatorUrl: 'http://127.0.0.1:7341',
  slots: 2,
  tools: ['bash', 'curl'],
  labels: ['microvm'],
}

/** A fleet token's shape, fixed so the document's bytes are. */
const token = 'a1b2c3d4e5f60718293a4b5c6d7e8f90'

const script = MicrovmScripts.startFirecracker({
  root: '/machines/vm-1/vm',
  home: '/machines/vm-1',
  machineId: guest.machineId,
  firecracker: '/host/bin/firecracker',
  jailer: null,
  curl: '/host/bin/curl',
  coordinatorUrl: guest.coordinatorUrl,
  slots: guest.slots,
  tools: guest.tools,
  labels: guest.labels,
  rootless: null,
  restore: null,
})

/** The `printf … | curl … http://localhost/mmds` line, and the half that builds the document. */
const mmdsLine = script.split('\n').find(line => line.includes('http://localhost/mmds')) ?? ''
const buildDocument = mmdsLine.slice(0, mmdsLine.indexOf(' | '))

const runShell = (source: string, env: Readonly<Record<string, string>> = {}) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const spawned = yield* spawner.spawn(ChildProcess.make('/bin/sh', ['-c', source], { env, extendEnv: true, stdin: 'ignore' }))
    const [stdout, stderr, exitCode] = yield* Effect.all(
      [Stream.mkString(Stream.decodeText(spawned.stdout)), Stream.mkString(Stream.decodeText(spawned.stderr)), spawned.exitCode],
      { concurrency: 'unbounded' },
    )

    return { stdout, stderr, exitCode: Number(exitCode) }
  })

/** The fake host's `field()`, verbatim, over a document passed in `$DOC` (one line, as `read` would take it). */
const readFields = (names: ReadonlyArray<string>) =>
  [
    'doc=$DOC',
    `field() { value=\${doc#*\\"$1\\":\\"}; printf '%s' "\${value%%\\"*}"; }`,
    ...names.map(name => `printf '${name}=%s\\n' "$(field ${name})"`),
  ].join('\n')

describe('the MMDS document the fake host reads', () => {
  it.effect('is one line of quoted strings, which the fake host’s field() cuts back to the guest’s arguments', () =>
    Effect.gen(function* () {
      assert.include(mmdsLine, 'printf')
      // `network` is empty for a fresh boot (set only for a restored copy) and the token arrives on stdin.
      const built = yield* runShell(`network=''\ntoken='${token}'\n${buildDocument}`, {})
      assert.strictEqual(built.exitCode, 0)
      const document = built.stdout
      assert.strictEqual(
        document,
        `{"notrecode":{"machineId":"vm-1","coordinatorUrl":"http://127.0.0.1:7341","slots":"2","tools":"bash,curl","labels":"microvm","network":"","token":"${token}"}}`,
      )
      // `read -r doc` takes one line: a document with a second line would hand the guest only its first.
      assert.notInclude(document, '\n')

      const read = yield* runShell(readFields(['machineId', 'coordinatorUrl', 'slots', 'tools', 'labels', 'network', 'token']), {
        DOC: document,
      })
      assert.strictEqual(read.exitCode, 0)
      assert.deepStrictEqual(
        Object.fromEntries(
          read.stdout
            .trim()
            .split('\n')
            .map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
        ),
        {
          machineId: guest.machineId,
          coordinatorUrl: guest.coordinatorUrl,
          slots: String(guest.slots),
          tools: guest.tools.join(','),
          labels: guest.labels.join(','),
          network: '',
          token,
        },
      )
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
