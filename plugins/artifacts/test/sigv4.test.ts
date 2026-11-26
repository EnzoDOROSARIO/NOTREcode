import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Layer } from 'effect'
import { Digest, Mac, SecureRandom } from 'effect/crypto'
import { signRequest } from '../src/sigv4.ts'

/** The crypto services SigV4 runs on: `effect/crypto`, never `node:crypto`. */
const crypto = Layer.mergeAll(Digest.layerWebCrypto, Mac.layerWebCrypto).pipe(Layer.provide(SecureRandom.layerWebCrypto))

const emptySha256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'

/**
 * AWS's published `get-vanilla` case from `aws-sig-v4-test-suite`: a GET of `/` with only `Host` and `X-Amz-Date` to
 * sign, the canonical request with an empty payload hash. The signature is the suite's expected value, so this fails if
 * canonicalization, the credential scope or the HMAC key derivation drifts.
 */
const getVanilla = {
  method: 'GET',
  url: 'https://example.amazonaws.com/',
  payloadHash: emptySha256,
  region: 'us-east-1',
  service: 'service',
  // Published fixtures of the AWS SigV4 test suite, not a credential of anyone's.
  accessKeyId: 'AKIDEXAMPLE',
  secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
  now: new Date('2015-08-30T12:36:00Z'),
} as const

describe('SigV4', () => {
  it.effect('signs the AWS get-vanilla vector exactly as published', () =>
    Effect.gen(function* () {
      const signed = yield* signRequest({ ...getVanilla, headers: {} })
      assert.deepStrictEqual(signed.headers, {
        host: 'example.amazonaws.com',
        'x-amz-date': '20150830T123600Z',
        authorization:
          'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31',
      })
    }).pipe(Effect.provide(NodeServices.layer), Effect.provide(crypto)),
  )
})
