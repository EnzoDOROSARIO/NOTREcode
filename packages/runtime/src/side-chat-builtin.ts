import { Schema } from 'effect'
import { builtin, type BuiltinPlugin } from './builtins.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'

/** What `plugins.builtin.side-chat.config` holds. */
const SideChatConfig = Schema.Struct({
  /** How much of the parent transcript one question carries, in characters. Default 12000. */
  transcriptChars: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1_000, maximum: 200_000 }))).annotate({
    description: 'How much of the parent transcript one question carries, in characters. Default 12000.',
  }),
  /** How many of the parent’s newest messages one question reads. Default 40. */
  transcriptMessages: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))).annotate({
    description: 'How many of the parent’s newest messages one question reads. Default 40.',
  }),
})

/**
 * A side chat about a thread (`threads.side.open`, `threads.side.ask`, `threads.side.promote`): a child conversation that
 * reads the thread's transcript as read-only context, answers in its own thread, and copies an answer the person chose
 * into the thread as a note. On by default: nothing runs until a panel, a CLI call or an agent opens one, and a question
 * spends model tokens only when it is asked.
 */
export const sideChatBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'side-chat',
    description:
      'A side chat about the current thread: a child conversation that reads the thread’s transcript as context, answers without posting into it, and can promote one chosen answer into the thread as a note. Opens in the web side panel and as the TUI’s `side` screen.',
    enabledByDefault: true,
    config: SideChatConfig,
    manifest: {
      tags: ['ui', 'agents'],
      area: 'general',
      requires: { plugins: ['threads', 'runs', 'agent-loop'] },
      capabilities: { operations: ['threads.side.*'] },
    },
    load: async config => [(await loadPlugin('@notrecode/side-chat')).sideChatPlugin(config)],
  })
