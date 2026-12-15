import { Host } from '@notrecode/host'
import { PortableCommands } from '@notrecode/host/portable-commands'
import { Kernel } from '@notrecode/kernel'
import { ContentHash } from '@notrecode/kernel/hash'
import { threadsGet, threadsTree } from '@notrecode/threads/contracts'
import { Effect, FileSystem, Option, Path } from 'effect'
import { AgentLoopFailure, type AgentMode } from './contracts.ts'
import type { MemoryPrompt } from './memory.ts'

/**
 * The frozen part of a thread's prompt: what the system prompt carries that is not the agent's own text or the
 * instruction files. The memory digest is read once per thread and compaction epoch and reused on every later step,
 * so a note saved mid-thread no longer moves the bytes a provider cache keys on. A compaction rewrites the history
 * anyway (the cache misses once), so that is when the digest is read again. In process, per plugin generation: a
 * restart reads it once more.
 */
export interface FrozenPrefixes {
  readonly memory: <E, R>(input: {
    readonly threadId: string
    readonly agentId: string
    /** The turn's own-memory role, part of the key so a preset switch reads the block again. */
    readonly role?: string | undefined
    /** The seq of the thread's latest compaction marker, 0 without one. */
    readonly epoch: number
    readonly read: Effect.Effect<MemoryPrompt | undefined, E, R>
  }) => Effect.Effect<MemoryPrompt | undefined, E, R>
}

/**
 * The threads whose memory digest is held: a server that served thousands of threads would otherwise keep one digest
 * for each of them, while only the threads being prompted need one.
 */
const frozenCapacity = 1_024

const makeFrozenPrefixes = (options: { readonly capacity?: number } = {}): FrozenPrefixes => {
  const capacity = Math.max(1, options.capacity ?? frozenCapacity)
  const frozen = new Map<string, { readonly epoch: number; readonly memory: MemoryPrompt | undefined }>()
  /** Inserts `key` last, so the first key is the thread prompted longest ago: that one falls out first. */
  const touch = (key: string, kept: { readonly epoch: number; readonly memory: MemoryPrompt | undefined }) => {
    frozen.delete(key)
    frozen.set(key, kept)
    if (frozen.size <= capacity) return
    const oldest = frozen.keys().next()
    if (!oldest.done) frozen.delete(oldest.value)
  }
  return {
    memory: input =>
      Effect.suspend(() => {
        // The role is part of the key: the same thread under a shared and an own preset keeps one block each.
        const key = `${input.threadId}/${input.agentId}/${input.role ?? ''}`
        const kept = frozen.get(key)
        if (kept !== undefined && kept.epoch === input.epoch) {
          touch(key, kept)
          return Effect.succeed(kept.memory)
        }
        return Effect.tap(input.read, memory => Effect.sync(() => touch(key, { epoch: input.epoch, memory })))
      }),
  }
}

/**
 * The plan-mode block at the end of the system prompt. Switching modes changes the offered tools, which come before the
 * system prompt in a provider's cache order, so the cache misses once either way; inside a mode the block is constant.
 */
const modeBlock = (mode: AgentMode): string | undefined =>
  mode === 'plan'
    ? [
        'You are in plan mode: read-only.',
        'Only read-only tools are offered, and any change you attempt (editing files, running commands, starting agents) is refused.',
        'Explore what you need, then answer with a plan: the goal, the changes file by file in order, how to verify them, and open questions.',
        'Do not implement it. The user approves the plan to switch back to build mode, and the plan becomes your instruction.',
      ].join(' ')
    : undefined

/**
 * What a model needs to know about a Windows machine before its first command: which shell `shell.run` speaks (the one
 * `shell: true` resolves everywhere in notrecode) and how paths look. Absent on macOS and Linux, so their prompt prefix
 * is byte-for-byte what it was; on Windows it is the same on every step, so a provider cache still serves it.
 */
const windowsHostBlock = Effect.gen(function* () {
  const host = yield* Host
  if (host.platform !== 'win32') return undefined
  const fs = yield* Effect.serviceOption(FileSystem.FileSystem)
  const path = yield* Effect.serviceOption(Path.Path)
  const shell =
    Option.isSome(fs) && Option.isSome(path) ? yield* PortableCommands.resolveWindowsShell({ fs: fs.value, path: path.value })(yield* host.env) : undefined
  const speaks =
    shell === undefined || shell.kind === 'posix'
      ? 'Shell commands run in Git Bash (bash from Git for Windows): write POSIX shell syntax; `C:\\Users\\…` is also `/c/Users/…` there, and Windows programs (`where`, `.exe` files) run as usual.'
      : shell.kind === 'powershell'
        ? 'Shell commands run in PowerShell, not a POSIX shell: write PowerShell syntax (`Get-ChildItem`, `$env:NAME`, `;` between commands).'
        : 'Shell commands run in cmd.exe, not a POSIX shell: write cmd syntax (`dir`, `%NAME%`, `&&` between commands).'
  return ['This machine runs Windows; paths look like `C:\\Users\\name\\project`.', speaks].join(' ')
})

/**
 * The ancestors of a thread, nearest first: a recorded parent link (`threads.link`, what a delegation records), then
 * the import and fork sources — read from `threads.tree`, so a child's ancestry here is the one the user sees. A profile
 * without the threads plugin has no lineage: no block.
 */
const ancestorsOf = (threadId: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    if (Option.isNone(yield* Effect.option(kernel.operation(threadsTree.id)))) return []
    const tree = yield* Effect.mapError(
      kernel.invoke(threadsTree, { threadId }).pipe(
        // A shared thread can be readable here without exposing the host's lineage tree.
        Effect.catchTag('ThreadNotFound', () => Effect.as(kernel.invoke(threadsGet, { thread: threadId }), null)),
      ),
      error =>
        new AgentLoopFailure({
          message: `threads.tree failed for ${threadId}: ${error._tag}`,
          hint: 'Check the threads plugin, then run the turn again.',
        }),
    )
    if (tree === null) return []
    const focus = tree.nodes.find(node => node.thread.id === threadId)
    const chain: Array<{ readonly threadId: string; readonly title: string }> = []
    const seen = new Set([threadId])
    const walk = (node: (typeof tree.nodes)[number] | undefined) => {
      const parent = node?.parent
      if (parent === undefined || parent === null || seen.has(parent.threadId)) return
      const parentNode = tree.nodes.find(candidate => candidate.thread.id === parent.threadId)
      seen.add(parent.threadId)
      chain.push({ threadId: parent.threadId, title: parentNode?.thread.title ?? parent.threadId })
      walk(parentNode)
    }
    walk(focus)
    return chain
  })

/**
 * Why the thread exists, as a line of the conversation rather than a part of the system prompt. A child repeats every
 * byte of its agent's system prompt and tool schemas, so a provider cache serves them; the paragraph naming this child's
 * parent is the one thing only this child can send, and it belongs after the cached prefix, not inside it.
 */
const threadsBlock = (ancestors: ReadonlyArray<{ readonly threadId: string; readonly title: string }>) =>
  ancestors.length === 0
    ? undefined
    : [
        '<thread-lineage>',
        `You are working in a thread started from another thread. It comes from: ${ancestors.map(ancestor => `"${ancestor.title}" (${ancestor.threadId})`).join(', then ')}.`,
        'Your parent reads your final answer; nothing else you post reaches it, so put everything it needs in that answer.',
        '</thread-lineage>',
      ].join('\n')

/** The frozen prompt prefix: the per-thread memory cache, the mode block and the hash `agent.context` reports. */
export class PromptPrefix {
  static readonly frozen = makeFrozenPrefixes
  static readonly modeBlock = modeBlock
  /** Windows only: the shell `shell.run` speaks and how paths look; `undefined` on macOS and Linux. */
  static readonly windowsHostBlock = windowsHostBlock
  /** The thread's ancestors, nearest first: empty for a root, or a profile without the threads plugin. */
  static readonly lineage = ancestorsOf
  static readonly threadsBlock = threadsBlock
  static readonly hash = ContentHash.short
}
