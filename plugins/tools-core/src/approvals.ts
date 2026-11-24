import { contribute, contributeEach, CurrentInvocation, definePlugin, type Invocation, type Kernel, type ParticipantKind, Verdict } from '@maocode/kernel'
import { Effect, Option } from 'effect'
import {
  type ApprovalMode,
  ApprovalModeChangeDenied,
  approvalOperations,
  approvalsGetMode,
  approvalsSetMode,
  fileMutations,
  isFullAccess,
  shellMutations,
} from './contracts.ts'

export interface ApprovalsOptions {
  /** Mode where neither the thread nor its project sets one. Defaults to `ask`. */
  readonly defaultMode?: ApprovalMode
  /** Configured modes per project and thread id; approvals.setMode overrides them at runtime. */
  readonly projects?: Readonly<Record<string, ApprovalMode>>
  readonly threads?: Readonly<Record<string, ApprovalMode>>
  /** Participant kinds never asked: a human calling a tool directly is the approver. Defaults to `['human']`. */
  readonly exempt?: ReadonlyArray<ParticipantKind>
  /** Operation ids `auto-edit` lets run. Defaults to the tools-core file mutations; add other plugins' edit tools here. */
  readonly edits?: ReadonlyArray<string>
  /**
   * Operation ids only `full-access` (alias `full-auto`) lets run. Defaults to shell.run, shell.kill and the processes
   * plugin's start, stop and restart (ids that are not loaded guard nothing).
   */
  readonly commands?: ReadonlyArray<string>
  /**
   * A thread's configured mode (`approvals.mode` set with `config.set --thread`), read per guarded call. It sits under
   * `approvals.setMode` for the thread and above the project and default. The policy stays config-free: the entry point
   * that knows where configuration lives passes it.
   */
  readonly threadMode?: (thread: string) => Effect.Effect<Option.Option<ApprovalMode>, never, Kernel>
}

const advice =
  'Approve this call, or ask the user to change the approval mode with approvals.setMode (or `mao config set approvals.mode full-access --thread <id>` for this thread, without --thread for the whole installation).'

/** Starting or stopping a long-running process is a command like `shell.run`. */
const processCommands = ['processes.start', 'processes.stop', 'processes.restart']

/**
 * The default approval policy: an admit guard on every workspace-changing tool, resolving the mode from the calling
 * thread, then its project, then the default. `ask` asks for every change, `auto-edit` lets file edits run and asks
 * for commands, `full-access` (alias `full-auto`) asks for nothing.
 */
export const approvalsPlugin = (options: ApprovalsOptions = {}) =>
  definePlugin({
    id: 'approvals',
    version: '1.0.0',
    operations: approvalOperations,
    setup: Effect.sync(() => {
      const modes = {
        thread: new Map<string, ApprovalMode>(Object.entries(options.threads ?? {})),
        project: new Map<string, ApprovalMode>(Object.entries(options.projects ?? {})),
      }
      const exempt = new Set<ParticipantKind>(options.exempt ?? ['human'])
      const edits = new Set(options.edits ?? fileMutations.map(operation => operation.id))
      const commands = new Set(options.commands ?? [...shellMutations.map(operation => operation.id), ...processCommands])

      const modeOf = (scope: { readonly project?: string | undefined; readonly thread?: string | undefined }) =>
        Effect.gen(function* () {
          const thread = scope.thread === undefined ? undefined : modes.thread.get(scope.thread)
          if (thread !== undefined) return { mode: thread, source: 'thread' } as const
          if (scope.thread !== undefined && options.threadMode !== undefined) {
            const configured = yield* options.threadMode(scope.thread)
            if (Option.isSome(configured)) return { mode: configured.value, source: 'thread' } as const
          }
          const project = scope.project === undefined ? undefined : modes.project.get(scope.project)
          if (project !== undefined) return { mode: project, source: 'project' } as const
          return { mode: options.defaultMode ?? 'ask', source: 'default' } as const
        })

      const verdictFor = (operationId: string, invocation: Invocation) =>
        Effect.gen(function* () {
          if (exempt.has(invocation.participant.kind)) return Verdict.allow
          const mode = (yield* modeOf(invocation.scope)).mode
          if (isFullAccess(mode)) return Verdict.allow
          if (mode === 'auto-edit' && edits.has(operationId)) return Verdict.allow
          return Verdict.ask(`${operationId} changes the workspace and the approval mode is ${mode}. ${advice}`)
        })

      const guard = contributeEach({
        select: operation => edits.has(operation.id) || commands.has(operation.id),
        build: operation => ({
          phase: 'admit',
          name: `mode:${operation.id}`,
          guard: () => Effect.flatMap(Effect.service(CurrentInvocation), invocation => verdictFor(operation.id, invocation)),
        }),
      })

      const getMode = contribute(approvalsGetMode).impl({
        name: 'get-mode',
        strength: 'default',
        run: input =>
          Effect.flatMap(Effect.service(CurrentInvocation), invocation =>
            modeOf(input.project === undefined && input.thread === undefined ? invocation.scope : input),
          ),
      })

      const setMode = contribute(approvalsSetMode).impl({
        name: 'set-mode',
        strength: 'default',
        run: input =>
          Effect.gen(function* () {
            const invocation = yield* Effect.service(CurrentInvocation)
            if (invocation.participant.kind !== 'human')
              return yield* new ApprovalModeChangeDenied({
                participant: invocation.participant.id,
                hint: 'Only a person can change approval modes. Ask the user to run approvals.setMode themselves.',
              })
            if (input.mode === null) modes[input.level].delete(input.id)
            else modes[input.level].set(input.id, input.mode)
            return { level: input.level, id: input.id, mode: input.mode }
          }),
      })

      return [guard, getMode, setMode]
    }),
  })
