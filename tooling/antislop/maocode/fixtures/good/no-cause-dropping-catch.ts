import { Effect } from 'effect'

export const read = Effect.tryPromise({ try: () => fetch('https://example.test'), catch: error => `fetch failed: ${String(error)}; retry later` })
