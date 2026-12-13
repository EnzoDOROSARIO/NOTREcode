import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, Layer } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import { makeProjectTrust } from '../../src/trust.ts'

/**
 * Boots the project trust store alone and prints its report, for a test that runs it under a heap cap. argv: <home>
 * <project>. A hostile `.notrecode/` (a 300 MB file, a symlink to /usr/bin) is a cloned repository's to write, so the walk
 * has to stay bounded; an unbounded read dies here as a heap out-of-memory exit instead of a report.
 */
const [home, project] = process.argv.slice(2)
const program = Effect.gen(function* () {
  const trust = yield* makeProjectTrust({ home: home ?? '', policy: { default: 'ask', reaskOnChange: true } })
  const report = yield* trust.status(project ?? '')

  return { fingerprint: report.fingerprint, status: report.status, files: report.loads.files, large: report.loads.large }
})

Effect.runPromise(program.pipe(Effect.provide(Layer.merge(NodeServices.layer, Digest.layerWebCrypto)))).then(
  result => process.stdout.write(JSON.stringify(result)),
  error => {
    process.stderr.write(`${String(error)}\n`)
    process.exitCode = 1
  },
)
