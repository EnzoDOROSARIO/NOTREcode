import { Config, Effect, Option } from 'effect'

/**
 * One GitHub connection for every git the queue starts, closed two minutes after its last use: connecting was 1.4 of
 * the 2.1 s a short question took. `landq.sh` exports the same value for the consumer it launches; the one inside
 * `notre serve` starts without that launcher, so the ports ask here. A `GIT_SSH_COMMAND` of the caller's own wins.
 */
const sharedConnection =
  'ssh -o ConnectTimeout=10 -o ServerAliveInterval=5 -o ServerAliveCountMax=3 -o ControlMaster=auto -o ControlPersist=120 -o ControlPath=~/.ssh/landq-%C'

/** What to add to a child's environment: nothing unless it is git and nobody chose its ssh. */
export const connectionEnv = Effect.fnUntraced(function* (program: string) {
  if (program !== 'git') return {}
  const own = yield* Config.String('GIT_SSH_COMMAND').pipe(
    Config.option,
    Effect.orElseSucceed(() => Option.none<string>()),
  )

  return Option.exists(own, value => value !== '') ? {} : { GIT_SSH_COMMAND: sharedConnection }
})
