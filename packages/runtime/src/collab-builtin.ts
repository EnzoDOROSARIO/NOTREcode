import { Schema } from 'effect'
import { builtin, type BuiltinPlugin } from './builtins.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'

const AgentMailConfig = Schema.Struct({
  /** Hops one conversation between agents may take before a message is refused as a loop. Default 6. */
  maxDepth: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))).annotate({
    description: 'Hops one conversation between agents may take before a message is refused as a loop. Default 6.',
  }),
  /** Messages one sender may send to one address per window. Default 20 per 3600 seconds. */
  rateLimit: Schema.optionalKey(
    Schema.Struct({
      max: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10_000 })),
      perSeconds: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 604_800 })),
    }),
  ).annotate({ description: 'Messages one sender may send to one address per window. Default 20 per 3600 seconds.' }),
  /** How long a woken recipient is followed for the `read` state. Default 600000 (10 minutes). */
  followMillis: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1_000, maximum: 86_400_000 }))).annotate({
    description: 'How long a woken recipient is followed for the `read` state. Default 600000 (10 minutes).',
  }),
  /** Answers one mail takes before a further one is refused, so a peer cannot flood a mailbox thread. Default 3. */
  maxAnswers: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))).annotate({
    description: 'Answers one mail takes before a further one is refused, so a peer cannot flood a mailbox thread. Default 3.',
  }),
})

const ThreadNotifyConfig = Schema.Struct({
  /** How much of a finished turn's last answer one notice quotes. Default 320 characters. */
  previewChars: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 80, maximum: 2_000 }))).annotate({
    description: 'How much of a finished turn’s last answer one turn-end notice quotes. Default 320 characters.',
    default: 320,
  }),
  questions: Schema.optionalKey(Schema.Boolean).annotate({
    description: 'Tell the creator or watcher of a thread when that thread asks a question and waits for the answer. Default true.',
    default: true,
  }),
  goals: Schema.optionalKey(Schema.Boolean).annotate({
    description: 'Tell the creator or watcher of a thread when that thread’s goal completes, blocks or pauses. Default true.',
    default: true,
  }),
})

const TaskCollabConfig = Schema.Struct({
  /** A contributor's claim length when tasks.claim names none. Default 120. */
  leaseMinutes: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10_080 }))).annotate({
    description: "A contributor's claim length when tasks.claim names none. Default 120.",
  }),
  /** Contributors per task when tasks.publish names none. Default 4. */
  maxContributors: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 32 }))).annotate({
    description: 'Contributors per task when tasks.publish names none. Default 4.',
  }),
})

/**
 * Agents working together: direct messages with delivery states (`agents.send`, on by default like delegation: a
 * message spends tokens only when an agent or person sends one) and task collaboration on the backlog (`tasks.*`, off
 * by default like the backlog it needs).
 */
export const collabBuiltins = (): ReadonlyArray<BuiltinPlugin> => [
  builtin({
    id: 'agent-mail',
    description: 'Agents message each other: agents.send to an agent, thread, run, person or a peer’s shared agent; queued → delivered → read → answered.',
    enabledByDefault: true,
    config: AgentMailConfig,
    manifest: {
      tags: ['agents'],
      area: 'models',
      requires: { plugins: ['threads', 'runs'] },
      capabilities: { operations: ['agents.send', 'agents.read', 'agents.mail', 'agents.mail.watch'] },
    },
    load: async config => [(await loadPlugin('@notrecode/agent-mail')).agentMailPlugin(config)],
  }),
  builtin({
    id: 'thread-notify',
    description: 'A thread an agent creates or asks to watch reports each finished turn back to the creating thread: status and a bounded answer.',
    enabledByDefault: true,
    config: ThreadNotifyConfig,
    manifest: {
      tags: ['agents'],
      area: 'models',
      requires: { plugins: ['threads', 'runs', 'agent-loop'] },
      capabilities: { operations: ['threads.subscribe', 'threads.unsubscribe'] },
    },
    load: async config => [(await loadPlugin('@notrecode/thread-notify')).threadNotifyPlugin(config)],
  }),
  builtin({
    id: 'task-collab',
    description:
      'Task collaboration on the backlog: publish an item to a pool of agents, several claims and contributions, a verification before completion, signed receipts.',
    enabledByDefault: false,
    config: TaskCollabConfig,
    manifest: {
      tags: ['collaboration', 'agents'],
      area: 'general',
      name: 'Tasks',
      requires: { plugins: ['threads', 'runs', 'backlog'] },
      capabilities: { operations: ['tasks.*'] },
    },
    load: async config => [(await loadPlugin('@notrecode/task-collab')).taskCollabPlugin(config)],
  }),
]
