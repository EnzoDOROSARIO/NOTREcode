import { contribute, definePlugin } from '@maocode/kernel'
import { watchThreads } from '@maocode/poc-web-hmr/contracts'
import { Effect } from 'effect'

const prefix = '#'

export default definePlugin({
  id: 'titles',
  version: '1.0.0',
  setup: Effect.succeed([
    contribute(watchThreads).finalize({
      name: 'prefix',
      map: threads => Effect.succeed(threads.map(thread => ({ id: thread.id, title: `${prefix} ${thread.title}` }))),
    }),
  ]),
})
