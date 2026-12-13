import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type DeviceCredentials, PairingLinks, pairDevice, RelaySocket, relayCryptoLayer } from '@notrecode/relay/client'
import { devicesConfirm, devicesList, devicesPair, relayServe } from '@notrecode/relay/contracts'
import { serveRelay } from '@notrecode/relay/node'
import { relayPlugin } from '@notrecode/relay'
import { SqlitePlatform } from '@notrecode/storage-sqlite'
import { ShellJobs, toolsCorePlugin, Workspace } from '@notrecode/tools-core'
import { fsRead, shellRun } from '@notrecode/tools-core/contracts'
import { connect } from '@notrecode/transport/client'
import { Deferred, Effect, FileSystem, Layer, Option, Path, Schema, Stream } from 'effect'
import { Socket } from 'effect/socket'
import { SqlClient } from 'effect/sql'
import { type AssistDevice, AssistScopes, assistPlugin, makeAssistSession } from '../src/index.ts'

/**
 * AS3 played end to end, the way a person meets it: a real help session over the loopback relay, and a helper who is not
 * curious about the project but about the machine. Three things a granted scope must survive:
 *
 * 1. a path outside the folder the host chose (the workspace root every `fs.*` tool resolves against),
 * 2. a grant that ran out: the same credentials replaying after the device's lifetime,
 * 3. an operation the scope never granted (`shell.run` under `--scope files`).
 *
 * Each refusal is the one the host can see — the session's audit line where the guard decides, the relay's own words
 * where the transport or the credential decides, because those two run before the kernel and outside the guard — and the
 * host's folder is byte-identical afterwards.
 */
const environment = Layer.mergeAll(NodeServices.layer, Socket.layerWebSocketConstructorGlobal, relayCryptoLayer)

const clientOf = (credentials: DeviceCredentials) =>
  connect(RelaySocket.url(credentials), { token: credentials.token }).pipe(Effect.provide(RelaySocket.layer(credentials)))

/**
 * One help session as `notre get-help --scope files` opens it: a temporary home whose `project` folder is the host's
 * workspace root, a secret one level above it, a loopback relay, the host's kernel with the `assist` guard, and a helper
 * device that paired, showed its match code and was admitted.
 */
const hostileSession = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const home = yield* fs.makeTempDirectoryScoped({ prefix: 'assist-hostile-' })
  const project = path.join(home, 'project')
  yield* fs.makeDirectory(project)
  yield* fs.writeFileString(path.join(project, 'hello.txt'), 'hello world\n')
  const secret = path.join(home, 'secrets.txt')
  yield* fs.writeFileString(secret, 'host secrets, for the host only\n')
  const auditPath = path.join(home, 'notre-get-help.log')

  const relay = yield* serveRelay({})
  // An hour between the session's own re-reads: only the per-call credential check can refuse a replay in time.
  const settings = { url: relay.wsUrl, appUrl: 'https://app.notrecode.test/', revocationCheckSeconds: 3_600 }
  const services = Layer.mergeAll(Workspace.layer(project), ShellJobs.layer, SqlitePlatform.node({ filename: path.join(home, 'relay.db') }))
  const session = yield* makeAssistSession({ scope: 'files', auditPath }).pipe(Effect.provide(NodeServices.layer))
  const host = yield* makeKernel([toolsCorePlugin(), relayPlugin(settings), assistPlugin({ session })]).pipe(Effect.provide(yield* Layer.build(services)))
  const connected = yield* Deferred.make<void>()
  yield* host.stream(relayServe, {}).pipe(
    Stream.runForEach(event => (event._tag === 'Connected' ? Deferred.succeed(connected, undefined) : Effect.void)),
    Effect.forkScoped,
  )
  yield* Deferred.await(connected)

  // Exactly what `notre get-help --scope files` mints: the scope's own operation ids, held until the host compares the code.
  const pairing = yield* host.invoke(devicesPair, {
    expose: [...AssistScopes.operations('files')],
    ttlSeconds: 600,
    deviceTtlSeconds: 3_600,
    confirm: true,
  })
  const link = PairingLinks.parse(pairing.link)
  if (Option.isNone(link)) return yield* Effect.die(`unparseable pairing link ${pairing.link}`)
  const credentials = yield* pairDevice({ link: link.value, name: 'hostile helper' })
  const device = (yield* host.invoke(devicesList, {})).devices[0]
  if (device === undefined) return yield* Effect.die('the helper paired and no device row exists')
  if (device.sas === null) return yield* Effect.die('a device paired for confirmation shows no match code')
  const helper: AssistDevice = { id: device.id, did: device.did, name: device.name, code: device.sas }
  yield* session.awaitConsent(helper)
  yield* host.invoke(devicesConfirm, { id: device.id, code: device.sas })
  yield* session.open(helper)
  const client = yield* clientOf(credentials)

  return { fs, path, home, project, secret, auditPath, session, host, client, credentials, services, helper }
})

/** One line of the host's audit file: the facts the terminal prints, machine-readable (`plugins/assist/src/audit.ts`). */
const AuditLine = Schema.Struct({
  at: Schema.Number,
  caller: Schema.String,
  operation: Schema.String,
  verdict: Schema.String,
  detail: Schema.optionalKey(Schema.String),
})
type AuditLine = typeof AuditLine.Type

/** The session's audit file, one JSON object per line, as the host's terminal and its file both carry it. */
const auditLines = (auditPath: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const none: ReadonlyArray<AuditLine> = []
    if (!(yield* fs.exists(auditPath))) return none
    const text = yield* fs.readFileString(auditPath)

    const decode = Schema.decodeUnknownOption(Schema.fromJsonString(AuditLine))
    return text
      .split('\n')
      .filter(line => line.trim().length > 0)
      .flatMap(line => Option.match(decode(line), { onNone: (): ReadonlyArray<AuditLine> => [], onSome: parsed => [parsed] }))
  })

/** Every name under the host's chosen folder: a hostile helper must leave it exactly as it found it. */
const contentsOf = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem

    return (yield* fs.readDirectory(directory)).sort()
  })

describe('a hostile helper inside a real help session', () => {
  it.live(
    'cannot read a path outside the folder the host chose, and the attempt is on the record',
    () =>
      Effect.gen(function* () {
        const { fs, project, secret, auditPath, client } = yield* hostileSession
        const before = yield* contentsOf(project)
        // Both shapes of the same attempt: a relative climb out of the root, and an absolute path to a host file.
        const relative = yield* Effect.flip(client.invoke(fsRead, { path: '../secrets.txt' }))
        assert.strictEqual(relative._tag, 'PathOutsideWorkspace')
        assert.include(relative._tag === 'PathOutsideWorkspace' ? relative.hint : '', 'inside')
        assert.notInclude(JSON.stringify(relative), 'host secrets', 'the refusal leaks nothing about the file')
        const absolute = yield* Effect.flip(client.invoke(fsRead, { path: secret }))
        assert.strictEqual(absolute._tag, 'PathOutsideWorkspace')

        // The host sees the attempt: the guard logged the call it let through to a tool that then refused it.
        const logged = yield* auditLines(auditPath)
        assert.include(
          logged.map(line => `${line.operation} ${line.verdict}`),
          'fs.read read',
        )
        assert.strictEqual(yield* fs.readFileString(secret), 'host secrets, for the host only\n', 'the secret is untouched')
        assert.deepStrictEqual(yield* contentsOf(project), before, 'the chosen folder is exactly as it was')
      }).pipe(Effect.scoped, Effect.provide(environment)),
    // A real loopback relay, a pairing, a confirmation and two refusals: well under the budget on a loaded machine.
    20_000,
  )

  it.live(
    'replaying an expired grant is refused on its next call and at the handshake',
    () =>
      Effect.gen(function* () {
        const { fs, project, client, credentials, services } = yield* hostileSession
        // The session runs; the grant is the device's lifetime, and it runs out while the helper is still connected.
        const read = yield* client.invoke(fsRead, { path: 'hello.txt' })
        assert.include(read.content, 'hello world')

        // The clock passing is the only thing that expires a grant: write the row past its expiry, as one process would.
        const now = Date.now()
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          yield* sql`UPDATE relay_devices SET expires_at = ${now - 1_000} WHERE did = ${client.participant.id}`
        }).pipe(Effect.provide(services))

        // The open session's very next call: refused by the credential, before the guard can ask the host anything.
        const refused = yield* Effect.flip(client.invoke(fsRead, { path: 'hello.txt' }))
        assert.strictEqual(refused._tag, 'OperationDenied')
        assert.include(refused._tag === 'OperationDenied' ? refused.reason : '', 'expired')
        assert.include(refused._tag === 'OperationDenied' ? refused.hint : '', 'reconnect', 'the recovery path is not a dead end')
        assert.notInclude(JSON.stringify(refused), 'hello world', 'the call ran nothing: no content came back')

        // The replay: the same credentials opening a new connection instead of using the session it already has.
        const replayed = yield* Effect.flip(clientOf(credentials))
        assert.strictEqual(replayed._tag, 'Unauthenticated')
        assert.include(replayed._tag === 'Unauthenticated' ? replayed.reason : '', 'expired')
        assert.include(replayed._tag === 'Unauthenticated' ? replayed.reason : '', 'notre pair', 'the handshake names the command')
        assert.deepStrictEqual(yield* contentsOf(project), ['hello.txt'], 'the chosen folder is exactly as it was')
        assert.isTrue(yield* fs.exists(`${project}/hello.txt`))
      }).pipe(Effect.scoped, Effect.provide(environment)),
    20_000,
  )

  it.live(
    'asking for shell.run a files scope never granted is refused, and no command ran',
    () =>
      Effect.gen(function* () {
        const { fs, project, client } = yield* hostileSession
        const refused = yield* Effect.flip(client.invoke(shellRun, { command: 'touch pwned' }))
        assert.strictEqual(refused._tag, 'OperationDenied')
        assert.strictEqual(refused._tag === 'OperationDenied' ? refused.by : '', 'transport')
        assert.include(refused._tag === 'OperationDenied' ? refused.reason : '', 'shell.run is not exposed')
        // The refusal is the transport's, so nothing reached the kernel and nothing reaches the disk either.
        assert.isFalse(yield* fs.exists(`${project}/pwned`), 'a command the scope did not grant never ran')
        assert.deepStrictEqual(yield* contentsOf(project), ['hello.txt'], 'the chosen folder is exactly as it was')
      }).pipe(Effect.scoped, Effect.provide(environment)),
    20_000,
  )
})
