import * as NodeHttpClient from '@effect/platform-node/NodeHttpClient'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Layer, Option, Path } from 'effect'
import { makeHolder } from '../src/holder/holder.ts'
import type { KeyGrant } from '../src/holder/shapes.ts'
import { makeRedactor } from '../src/holder/redact.ts'
import { grantFault, requestFault } from '../src/holder/rules.ts'
import { openState } from '../src/holder/state.ts'
import { makeCertificate, spellings, startTestService } from './fixtures/test-service.ts'

/** The key holder against a real HTTPS service on this machine. The key is invented; no mocks. */

const invented = 'inv/ented+key&"7f3a9c<1b2d'

const grantFor = (origin: string, change: Partial<KeyGrant> = {}): KeyGrant => ({
  origin,
  methods: ['GET', 'POST'],
  paths: ['/v1/*'],
  perMinute: 100,
  header: 'authorization',
  prefix: 'Bearer ',
  ...change,
})

const scene = (change: Partial<KeyGrant> = {}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-key-holder-' })
    const certificate = yield* makeCertificate(root)
    const service = yield* startTestService(certificate)
    const folder = path.join(root, 'state')
    const state = yield* openState(folder)
    yield* state.add({ name: 'TOKEN', value: invented, grant: grantFor(service.origin, change) })
    const client = yield* Layer.build(NodeHttpClient.layerUndiciOptions({ connect: { ca: certificate.cert } }))
    const open = Effect.flatMap(openState(folder), makeHolder).pipe(Effect.provide(client))
    const holder = yield* open
    const get = (place: string, method: 'GET' | 'POST' | 'PUT' = 'GET') =>
      holder.request({ key: 'TOKEN', method, url: place.startsWith('https:') ? place : `${service.origin}${place}`, run: 'claude' })

    return { service, state, client, folder, open, holder, get, logFile: path.join(folder, 'uses.jsonl') }
  })

const onNode = <A, E, R>(effect: Effect.Effect<A, E, R>) => effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer))

describe('what a key allows', () => {
  const grant = grantFor('https://api.example.com', { paths: ['/v1/*/items', '/v1/me'] })
  const fault = (url: string, method = 'GET') => requestFault(grant, { method, url })

  it('covers its own host, methods and paths', () => {
    assert.isNull(fault('https://api.example.com/v1/me'))
    assert.isNull(fault('https://api.example.com/v1/7/items?page=2', 'POST'))
  })

  it.each([
    'https://api.example.com.evil.test/v1/me',
    'https://evil.test/v1/me',
    'https://api.example.com:8443/v1/me',
    'http://api.example.com/v1/me',
    'https://API.example.com/v1/me',
    'https://api.example.com@evil.test/v1/me',
    'https://user:pass@api.example.com/v1/me',
    'https://api.example.com/v1/me/../keys',
    'https://api.example.com/v1/%2e%2e/me',
    'https://api.example.com/v1/7%2Fkeys/items',
    'https://api.example.com/v1/7%252Fkeys/items',
    String.raw`https://api.example.com/v1\me`,
    'https://api.example.com//v1/me',
    'https://api.example.com/v1//items',
    'https://api.example.com/v1/7/8/items',
    'https://api.example.com/v1/me/',
    'https://api.example.com/v1/me#x',
    'not an address',
  ])('refuses %s', url => {
    assert.isNotNull(fault(url))
  })

  it('refuses a method that is not on the list', () => {
    assert.isNotNull(fault('https://api.example.com/v1/me', 'PUT'))
  })

  it.each([
    { origin: 'http://api.example.com' },
    { origin: 'https://10.0.0.7' },
    { origin: 'https://[::1]' },
    { origin: 'https://api.example.com/v1' },
    { header: 'host' },
    { header: 'Authorization' },
    { paths: ['v1'] },
    { paths: ['/v1/a*'] },
    { paths: ['/v1/%2e%2e'] },
  ])('a person cannot add %o', change => {
    assert.isNotNull(grantFault(grantFor('https://api.example.com', change)))
  })
})

describe('taking the key out of text', () => {
  it('finds every spelling, and leaves other text alone', () => {
    const redact = makeRedactor({ name: 'TOKEN', value: invented })
    const all = spellings(invented)
    const missed = all.filter(text => !redact(`before ${text} after`).includes('[redacted:TOKEN]'))
    assert.deepStrictEqual(missed, [])
    // What is left of a line around the key is only what stood around it, never a character that holds a part of the key.
    const left = all
      .map(text =>
        redact(text)
          .replace('[redacted:TOKEN]', '')
          .replace('Bearer ', '')
          .replaceAll(/["\\=:]/gu, ''),
      )
      .filter(text => text.length > 8)
    assert.deepStrictEqual(left, [])
    assert.strictEqual(redact('{"id":7,"name":"plain"}'), '{"id":7,"name":"plain"}')
  })
})

/** Every character a key may hold. */
const everyCharacter = Array.from({ length: 0x7e - 0x20 }, (_, index) => String.fromCharCode(0x21 + index)).join('')

describe('taking out any key a person may add', () => {
  it.each(['invented-key-with-hyphens', everyCharacter])('finds every spelling of %s', value => {
    const redact = makeRedactor({ name: 'TOKEN', value })
    assert.deepStrictEqual(
      spellings(value).filter(text => !redact(`before ${text} after`).includes('[redacted:TOKEN]')),
      [],
    )
  })
})

describe('the holder', () => {
  it.live('sends nothing when the stop comes between its log line and the request', () =>
    onNode(
      Effect.gen(function* () {
        const { service, state, client } = yield* scene()
        const holder = yield* makeHolder({
          ...state,
          record: use => Effect.andThen(state.record(use), use.outcome === 'sent' ? state.stop : Effect.void),
        }).pipe(Effect.provide(client))
        const refused = yield* Effect.flip(holder.request({ key: 'TOKEN', method: 'GET', url: `${service.origin}/v1/echo`, run: 'claude' }))
        assert.strictEqual(refused.reason, 'stopped')
        assert.lengthOf(service.received, 0)
      }),
    ),
  )

  it.live('sends the request with the key and answers without it, also when the service repeats it', () =>
    onNode(
      Effect.gen(function* () {
        const { get, service } = yield* scene()
        const echoed = yield* get('/v1/echo?page=1')
        assert.strictEqual(service.received[0]?.authorization, `Bearer ${invented}`)
        assert.strictEqual(echoed.status, 200)
        assert.include(echoed.body, '"hello":"agent"')
        assert.include(echoed.body, '[redacted:TOKEN]')
        const spelled = yield* get('/v1/spellings')
        assert.strictEqual(spelled.body.split('[redacted:TOKEN]').length - 1, spellings(invented).length)
        assert.strictEqual(spelled.contentType, 'text/plain; note=[redacted:TOKEN]')
        const denied = yield* get('/v1/denied')
        assert.deepInclude(denied, { status: 401, body: 'bad key [redacted:TOKEN]' })
      }),
    ),
  )

  it.live('never follows a redirect', () =>
    onNode(
      Effect.gen(function* () {
        const { get, service } = yield* scene()
        const refused = yield* Effect.flip(get('/v1/redirect'))
        assert.strictEqual(refused.reason, 'redirect')
        assert.lengthOf(service.received, 1)
      }),
    ),
  )

  it.live.each(['packed', 'wide', 'long', 'broken'])('withholds a %s answer whole', kind =>
    onNode(
      Effect.gen(function* () {
        const { get } = yield* scene()
        const refused = yield* Effect.flip(get(`/v1/${kind}`))
        assert.strictEqual(refused.reason, kind === 'broken' ? 'unreachable' : 'answer-withheld')
        assert.notInclude(JSON.stringify(refused), invented.slice(0, 6))
      }),
    ),
  )

  it.live('refuses what the list does not cover, sends nothing and writes it down', () =>
    onNode(
      Effect.gen(function* () {
        const { get, holder, service, state } = yield* scene()
        const reasons = yield* Effect.all([
          Effect.flip(get('https://elsewhere.test/v1/echo')),
          Effect.flip(get('/v2/echo')),
          Effect.flip(get('/v1/echo', 'PUT')),
          Effect.flip(holder.request({ key: 'OTHER', method: 'GET', url: `${service.origin}/v1/echo`, run: 'claude' })),
        ])
        assert.deepStrictEqual(
          reasons.map(each => each.reason),
          ['not-allowed', 'not-allowed', 'not-allowed', 'unknown-key'],
        )
        assert.lengthOf(service.received, 0)
        const uses = (yield* state.uses(10)).toReversed()
        assert.deepStrictEqual(
          uses.map(use => [use.key, use.run, use.method, use.host, use.path, use.outcome]),
          [
            ['TOKEN', 'claude', 'GET', 'elsewhere.test', '/v1/echo', 'refused'],
            ['TOKEN', 'claude', 'GET', new URL(service.origin).host, '/v2/echo', 'refused'],
            ['TOKEN', 'claude', 'PUT', new URL(service.origin).host, '/v1/echo', 'refused'],
            ['OTHER', 'claude', 'GET', new URL(service.origin).host, '/v1/echo', 'refused'],
          ],
        )
      }),
    ),
  )

  it.live('writes a use down before it sends, and sends nothing it cannot write down', () =>
    onNode(
      Effect.gen(function* () {
        const { get, logFile, service, state } = yield* scene()
        const fs = yield* FileSystem.FileSystem
        yield* get('/v1/echo?secret=in-the-query')
        const uses = yield* state.uses(10)
        assert.deepStrictEqual(
          uses.map(use => [use.outcome, use.status]),
          [
            ['answered', 200],
            ['sent', null],
          ],
        )
        assert.notInclude(yield* fs.readFileString(logFile), 'in-the-query')
        yield* fs.remove(logFile)
        yield* fs.makeDirectory(logFile)
        const refused = yield* Effect.flip(get('/v1/echo'))
        assert.strictEqual(refused.reason, 'storage')
        assert.lengthOf(service.received, 1)
      }),
    ),
  )

  it.live('stops all use, and a holder that starts again is still stopped until a person resumes', () =>
    onNode(
      Effect.gen(function* () {
        const { get, holder, open, service, state } = yield* scene()
        yield* get('/v1/echo')
        yield* holder.stop()
        assert.strictEqual((yield* Effect.flip(get('/v1/echo'))).reason, 'stopped')
        const again = yield* open
        const ask = again.request({ key: 'TOKEN', method: 'GET', url: `${service.origin}/v1/echo`, run: 'claude' })
        assert.strictEqual((yield* Effect.flip(ask)).reason, 'stopped')
        assert.lengthOf(service.received, 1)
        yield* state.resume
        assert.strictEqual((yield* ask).status, 200)
      }),
    ),
  )

  it.live('keeps to the rate a person set', () =>
    onNode(
      Effect.gen(function* () {
        const { get, service } = yield* scene({ perMinute: 2 })
        yield* get('/v1/echo')
        yield* get('/v1/echo')
        assert.strictEqual((yield* Effect.flip(get('/v1/echo'))).reason, 'too-many')
        assert.lengthOf(service.received, 2)
      }),
    ),
  )

  it.live('does not start while other users can open its folder or its key file, and says nothing of a broken one', () =>
    onNode(
      Effect.gen(function* () {
        const { folder, holder } = yield* scene()
        const fs = yield* FileSystem.FileSystem
        const keyFile = `${folder}/keys.json`
        yield* fs.chmod(keyFile, 0o640)
        assert.strictEqual((yield* Effect.flip(openState(folder))).reason, 'storage')
        yield* fs.chmod(keyFile, 0o600)
        yield* fs.chmod(folder, 0o750)
        assert.strictEqual((yield* Effect.flip(openState(folder))).reason, 'storage')
        yield* fs.chmod(folder, 0o700)
        // Both break at the key's own text, so an error that quotes what it could not read would hold it.
        yield* Effect.forEach([`[${invented}`, `[{"name":"TOKEN","value":"unread","grant":"${invented.slice(0, 9)}"}]`], text =>
          Effect.gen(function* () {
            yield* fs.writeFileString(keyFile, text)
            const broken = yield* Effect.flip(holder.overview({ limit: 1 }))
            assert.notInclude(JSON.stringify(broken), invented.slice(0, 9))
          }),
        )
      }),
    ),
  )

  it.live('does not start on a folder or a key file that belongs to another user', () =>
    onNode(
      Effect.gen(function* () {
        const { folder } = yield* scene()
        const fs = yield* FileSystem.FileSystem
        const own = Option.getOrThrow((yield* fs.stat(folder)).uid)
        yield* openState(folder, own)
        const refused = yield* Effect.flip(openState(folder, own + 1))
        assert.strictEqual(refused.reason, 'storage')
        assert.include(refused.message, 'another user')
      }),
    ),
  )

  it.live('takes only a whole key under a free name', () =>
    onNode(
      Effect.gen(function* () {
        const { service, state } = yield* scene()
        const add = (name: string, value: string) => state.add({ name, value, grant: grantFor(service.origin) })
        const refused = yield* Effect.all([
          Effect.flip(add('TOKEN', 'another-invented-key')),
          Effect.flip(add('SHORT', 'abc')),
          Effect.flip(add('LINE', 'two\r\nlines-of-a-key')),
        ])
        assert.notInclude(JSON.stringify(refused), 'another-invented-key')
        yield* state.remove('TOKEN')
        assert.deepStrictEqual(yield* state.keys, [])
      }),
    ),
  )
})
