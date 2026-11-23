import * as Alchemy from 'alchemy'
import * as Command from 'alchemy/Command'
import { Effect } from 'effect'

/**
 * VPS profile: the same kernel, plugin and HTTP contract as the Durable Object, on Node 24 with `node:sqlite`
 * under systemd. Works with any SSH-reachable host; Alchemy re-runs the deploy only when the shipped sources change.
 */
export default Alchemy.Stack(
  'maocode-vps',
  { providers: Command.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    yield* Command.Exec('MaocodeThreadsVps', {
      command: './deploy/vps-deploy.sh',
      timeout: '10 minutes',
      memo: { include: ['src/**', 'deploy/**', 'package.json', '../../packages/kernel/src/**'] },
    })
    return { health: 'curl http://$MAOCODE_VPS_HOST:3000/health' }
  }),
)
