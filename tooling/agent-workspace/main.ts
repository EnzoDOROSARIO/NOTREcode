import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, Path, Schema, Stdio } from 'effect'
import { AgentWorkspaces } from './agent-workspace.ts'

/**
 * `pnpm run agent:workspace <name> [--base <revset>] [--no-install]` creates `<repo-parent>/agent-<name>` as a jj
 * workspace and installs its dependencies; `--list` shows the agent workspaces and the changes each one holds;
 * `--remove <name>` forgets one and deletes its folder, refusing while it holds a change nothing else keeps.
 */

class AgentWorkspaceUsage extends Schema.TaggedError<AgentWorkspaceUsage>()('AgentWorkspaceUsage', { message: Schema.String, hint: Schema.String }) {}

const usage = 'Usage: agent:workspace <name> [--base <revset>] [--no-install] | --list | --remove <name>'

const seconds = (millis: number) => `${(millis / 1000).toFixed(1)} s`

const program = Effect.gen(function* () {
  const path = yield* Path.Path
  const args = yield* (yield* Stdio.Stdio).args
  const context = { cwd: path.resolve('.') }
  const valueOf = (flag: string) => {
    const index = args.indexOf(flag)
    return index === -1 ? undefined : args[index + 1]
  }
  if (args.includes('--list')) {
    const workspaces = yield* AgentWorkspaces.list(context)
    if (workspaces.length === 0) return yield* Console.log('No agent workspace in this repository.')
    for (const workspace of workspaces) {
      const state = workspace.held.length === 0 ? 'clean' : `holds ${workspace.held.length}: ${AgentWorkspaces.describeHeld(workspace.held)}`
      yield* Console.log(`${workspace.name}\t${workspace.root}\t@ ${workspace.changeId}\t${state}`)
    }
    return
  }
  if (args.includes('--remove')) {
    const name = valueOf('--remove')
    if (name === undefined) return yield* new AgentWorkspaceUsage({ message: '--remove needs a name.', hint: usage })
    const removed = yield* AgentWorkspaces.remove({ context, name })
    return yield* Console.log(
      removed.deleted
        ? `Removed ${removed.name} and deleted ${removed.root}.`
        : `Forgot ${removed.name}; left ${removed.root} on disk (not created by this tool).`,
    )
  }
  const base = valueOf('--base')
  if (args.includes('--revision')) return yield* new AgentWorkspaceUsage({ message: '--revision was renamed --base.', hint: usage })
  const name = args.find((argument, index) => !argument.startsWith('--') && args[index - 1] !== '--base')
  if (name === undefined) return yield* new AgentWorkspaceUsage({ message: 'Missing the agent name.', hint: usage })
  const created = yield* AgentWorkspaces.create({ context, name, base, install: !args.includes('--no-install') })
  yield* Console.log(created.root)
  yield* Console.log(`base: ${created.base.revision} ${created.base.changeId} ${created.base.commitId} ${created.base.description}`)
  yield* Console.log(
    `jj workspace add ${seconds(created.createMillis)}${created.installMillis === undefined ? ', no install' : `, pnpm install ${seconds(created.installMillis)}`}`,
  )
})

// Print the recovery hint with the message; the default error log shows a stack instead.
NodeRuntime.runMain(
  program.pipe(
    Effect.tapError(error => Console.error(error._tag === 'PlatformError' ? error.message : `${error.message}\n${error.hint}`)),
    Effect.provide(NodeServices.layer),
  ),
  { disableErrorReporting: true },
)
