import { Effect } from 'effect'

export const read = Effect.tryPromise({ try: () => fetch('https://example.test'), catch: () => 'failed' })
