import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Layer, Option, Path, Ref, Stream } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { ChildProcess } from 'effect/process'
import { Invites, type Invite, ReleaseBaseUrl, ReleaseSums, oneLiner } from '../src/invite.ts'

const invite: Invite = {
  id: 'inv_01',
  peerLink: 'notre-relay-pair:#relay=wss%3A%2F%2Frelay.test&rv=rv_1&did=did%3Akey%3Azabc&pid=pair_1&sk=secret',
  helper: 'mine',
  scope: 'read',
  minutes: 30,
  relayAppUrl: 'https://app.notrecode.test/',
}

/** The one asset this machine would run, so the test exercises the real `uname` branches of the script. */
const assetOf = (platform: string, arch: string) => {
  if (platform === 'darwin' && arch === 'arm64') return 'darwin-arm64'
  if (platform === 'darwin') return 'darwin-x64'
  if (arch === 'arm64') return 'linux-arm64'
  return 'linux-x64'
}

const sha256 = (bytes: Uint8Array) =>
  Effect.gen(function* () {
    const digest = yield* Digest.Digest
    return yield* digest.digestHex(Digest.sha256, bytes)
  }).pipe(Effect.provide(Digest.layerWebCrypto))

const fakeSum = (_name: string) => 'a'.repeat(64)

/** A shell script standing in for the release binary: it records the exact command line it was run with, then its directory. */
const stubBinary = '#!/bin/sh\nprintf \'%s\\n%s\' "$*" "$(dirname "$0")" > "$MARKER"\n'

/** A local file server with the same shape as the GitHub release: one asset plus `SHA256SUMS`. */
const releaseServer = (initial: Uint8Array) =>
  Effect.gen(function* () {
    const asset = yield* Ref.make(initial)
    const context = yield* Layer.build(NodeHttpServer.layerTest)
    const baseUrl = yield* Effect.gen(function* () {
      yield* HttpServer.serveEffect(
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest
          if (request.url.endsWith('/SHA256SUMS')) return HttpServerResponse.text(yield* Ref.get(sumsRef))

          return HttpServerResponse.uint8Array(yield* Ref.get(asset))
        }),
      )
      return yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))
    }).pipe(Effect.provideContext(context))
    const sumsRef = yield* Ref.make('')

    return { baseUrl, asset, sumsRef }
  })

const runLine = (script: string, marker: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const child = yield* ChildProcess.make('sh', ['-c', script], { env: { MARKER: marker }, extendEnv: true, stdin: 'ignore' })
      const [exitCode, stderr] = yield* Effect.all([child.exitCode, Stream.mkString(Stream.decodeText(child.stderr))], { concurrency: 'unbounded' })

      return { exitCode: Number(exitCode), stderr }
    }),
  ).pipe(Effect.provide(NodeServices.layer))

describe('help-session invite', () => {
  it('round-trips the blob and refuses a tampered one', () => {
    const encoded = Invites.encode(invite)
    assert.isTrue(encoded.startsWith('notre-invite-1:'))
    assert.deepStrictEqual(Option.getOrThrow(Invites.decode(encoded)), invite)
    assert.isTrue(Option.isNone(Invites.decode('notre-invite-1:not-base64url!!')))
    assert.isTrue(Option.isNone(Invites.decode('notre-relay-pair:#relay=x')))
  })

  it('needs all four release hashes, because the helper does not know the host’s platform', () => {
    const text = ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64'].map(name => `${fakeSum(name)}  notre-${name}`).join('\n')
    assert.deepStrictEqual(Object.keys(Option.getOrThrow(ReleaseSums.parse(text))).sort(), ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64'])
    assert.isTrue(Option.isNone(ReleaseSums.parse(text.split('\n').slice(0, 2).join('\n'))))
  })

  it('the one-liner uses the configured release base, the flag wins over it, and an unset base is this version’s public mirror', () => {
    const text = ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64'].map(name => `${fakeSum(name)}  notre-${name}`).join('\n')
    const sums = Option.getOrThrow(ReleaseSums.parse(text))
    const encoded = Invites.encode(invite)
    const configured = 'https://releases.example.test/cli/0.0.1/'

    const fromSetting = oneLiner({ invite: encoded, baseUrl: ReleaseBaseUrl.resolve({ version: '0.0.1', flag: undefined, setting: configured }), sums })
    assert.include(fromSetting, 'https://releases.example.test/cli/0.0.1/notre-', 'assist.releaseBaseUrl is where the line downloads from')
    assert.notInclude(fromSetting, 'r2.dev', 'the configured base replaces the public mirror default')

    const fromFlag = oneLiner({
      invite: encoded,
      baseUrl: ReleaseBaseUrl.resolve({ version: '0.0.1', flag: 'https://flag.example.test/cli/9.9.9', setting: configured }),
      sums,
    })
    assert.include(fromFlag, 'https://flag.example.test/cli/9.9.9/notre-', '--release-url wins over the setting')
    assert.notInclude(fromFlag, 'releases.example.test')

    const fromDefault = oneLiner({ invite: encoded, baseUrl: ReleaseBaseUrl.resolve({ version: '0.0.1', flag: undefined, setting: undefined }), sums })
    assert.include(
      fromDefault,
      'https://pub-03b1bc87d4bf4953be2823797a4755e0.r2.dev/cli/0.0.1/notre-',
      'with nothing configured the line downloads from the public mirror',
    )
  })

  it.live(
    'the one-liner downloads the release binary, verifies the hash embedded in the line and runs get-help --join',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-invite-' })
        const marker = path.join(dir, 'ran')
        const bin = new TextEncoder().encode(stubBinary)
        const target = assetOf(process.platform, process.arch)
        const targetHash = yield* sha256(bin)
        const text = [
          `${targetHash}  notre-${target}`,
          ...['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64'].filter(name => name !== target).map(name => `${fakeSum(name)}  notre-${name}`),
        ].join('\n')
        const server = yield* releaseServer(bin)
        yield* Ref.set(server.sumsRef, text)
        const sums = Option.getOrThrow(ReleaseSums.parse(text))
        const encoded = Invites.encode(invite)
        const script = oneLiner({ invite: encoded, baseUrl: server.baseUrl, sums })
        assert.include(script, targetHash, 'the hash for this platform is embedded in the line itself')
        assert.include(script, encoded, 'the host runs get-help --join with the invite blob')

        const good = yield* runLine(script, marker)
        assert.strictEqual(good.exitCode, 0, `the one-liner should succeed: ${good.stderr}`)
        const [ran, binaryDir = ''] = (yield* fs.readFileString(marker)).split('\n')
        assert.strictEqual(ran, `get-help --join ${encoded} --temporary-home`)
        assert.isFalse(yield* fs.exists(binaryDir), 'the line deletes its directory once the host side exits')
        yield* fs.remove(marker)

        // The release was tampered with after the helper minted the line: the embedded hash no longer matches.
        yield* Ref.set(server.asset, new TextEncoder().encode(`${stubBinary}\necho tampered\n`))
        const tampered = yield* runLine(script, marker)
        assert.notStrictEqual(tampered.exitCode, 0)
        assert.include(tampered.stderr, 'checksum')
        assert.isFalse(yield* fs.exists(marker), 'a binary that fails its checksum must never run')
      }).pipe(Effect.provide(NodeServices.layer)),
    20_000,
  )
})
