import { Effect } from 'effect'

export const fire = () => {
  void Promise.resolve(1).then(value => value + 1)
  return Effect.void
}
