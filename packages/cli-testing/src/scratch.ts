import { Effect, Path } from 'effect'
import { scratch } from '@notrecode/cli-plugin/testing/scratch'

export { scratch, withScript } from '@notrecode/cli-plugin/testing/scratch'
export type { Scratch } from '@notrecode/cli-plugin/testing/scratch'

/**
 * A scratch home that shares (`sharing: true`), as after the first Share: members, invitations, comments and drafts
 * load though one person uses it. A fresh home is solo and leaves them off (multiplayer M34).
 */
export const sharingScratch = Effect.gen(function* () {
  const path = yield* Path.Path
  const dirs = yield* scratch
  yield* dirs.writeFile(path.join(dirs.home, 'config.json'), `${JSON.stringify({ sharing: true })}\n`)

  return dirs
})
