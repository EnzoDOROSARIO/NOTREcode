import { contribute } from '@notrecode/kernel/contribution'
import { CurrentInvocation, withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { processesStart, processesStop } from '@notrecode/processes/contracts'
import { contributeUi } from '@notrecode/runtime-contracts/ui'
import { Effect } from 'effect'
import { projectScriptsList, projectScriptsRun, projectScriptsStop, ScriptNotFound } from './contracts.ts'
import type { ProjectScript, ProjectScriptsOptions } from './settings.ts'
import { runScriptCommand, scriptsMenu } from './ui-metadata.ts'

/**
 * `project-scripts`: the run actions a project declares, run under the process supervisor. The scripts are the plugin's
 * settings for the project the server runs in (a trusted project's `.notrecode/` settings replace the installation's), so
 * a change applies as a new generation and the list is always what the settings say. Nothing runs on its own.
 */

/** The process a script's run is: one per script, so a second press returns the running one (`processes.start`). */
const processOf = (script: ProjectScript) => `script:${script.id}`

export const makeProjectScriptsPlugin = (options: ProjectScriptsOptions = {}) =>
  definePlugin({
    id: 'project-scripts',
    version: '0.1.0',
    operations: [projectScriptsList, projectScriptsRun, projectScriptsStop],
    setup: Effect.sync(() => {
      const scripts = options.scripts ?? []
      const find = (id: string) => {
        const script = scripts.find(each => each.id === id)
        return script === undefined
          ? Effect.fail(
              new ScriptNotFound({
                id,
                declared: scripts.map(each => each.id),
                message: `This project declares no script ${id}`,
                hint:
                  scripts.length === 0
                    ? 'Declare one in Settings › Project scripts (or `notre config set project-scripts.scripts`), then run it again.'
                    : `Run one it declares: ${scripts.map(each => each.id).join(', ')} (\`notre scripts list\`).`,
              }),
            )
          : Effect.succeed(script)
      }
      return [
        contribute(projectScriptsList).impl({
          name: 'project-scripts-list',
          strength: 'default',
          run: () => Effect.succeed({ scripts: scripts.map(script => ({ ...script, process: processOf(script) })) }),
        }),
        contribute(projectScriptsRun).impl({
          name: 'project-scripts-run',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const script = yield* find(input.id)
              const kernel = yield* Kernel
              const invocation = yield* CurrentInvocation
              const thread = input.thread ?? invocation.scope.thread
              // The thread's own workspace is the cwd `processes.start` defaults to: the call runs in that thread's scope.
              const scope = thread === undefined ? invocation : { ...invocation, scope: { ...invocation.scope, thread } }
              const name = processOf(script)
              const start = thread === undefined ? { name, command: script.command } : { name, command: script.command, thread }
              const process = yield* kernel.invoke(processesStart, start).pipe(withInvocation(scope))
              yield* Effect.annotateCurrentSpan({ script: script.id })

              return { process, previewUrl: script.previewUrl ?? null }
            }).pipe(Effect.withSpan('script run')),
        }),
        contribute(projectScriptsStop).impl({
          name: 'project-scripts-stop',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const script = yield* find(input.id)
              const kernel = yield* Kernel

              return { process: yield* kernel.invoke(processesStop, { name: processOf(script) }) }
            }).pipe(Effect.withSpan('script stop')),
        }),
        contributeUi({ plugin: 'project-scripts', entries: [scriptsMenu, runScriptCommand] }),
      ]
    }),
  })
