import * as Alchemy from 'alchemy'
import * as Command from 'alchemy/Command'
import { Effect } from 'effect'

/**
 * VPS profile: `src/vps.ts` under systemd on any SSH-reachable host with Node ≥ 24.11 and pnpm. Alchemy runs
 * `scripts/vps-deploy.sh` (rsync, install, install the unit, restart, wait for the port) with its `Command.Exec`
 * resource and re-runs it only when a shipped source changes; state is `localState()`, files on the deploying machine.
 */
export default Alchemy.Stack(
  'maocode-vps',
  { providers: Command.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    yield* Command.Exec('MaocodeThreadsVps', {
      command: './scripts/vps-deploy.sh',
      timeout: '10 minutes',
      memo: {
        include: [
          'src/**',
          'scripts/**',
          'package.json',
          // The runtime the VPS entry imports; a change to any of these must re-run the deploy.
          '../../packages/kernel/src/**',
          '../../packages/runtime/src/**',
          '../../packages/transport/src/**',
          '../../plugins/storage-sqlite/src/**',
          '../../plugins/threads/src/**',
        ],
      },
    })
    return { health: 'curl -s -o /dev/null -w "%{http_code}" http://$MAOCODE_VPS_HOST:7340/ (404 expected: any status means the server is bound)' }
  }),
)
