import { Effect } from 'effect'

export const run = async () => {
  try {
    return await Effect.runPromise(Effect.succeed(1))
  } catch {
    return 0
  }
}
