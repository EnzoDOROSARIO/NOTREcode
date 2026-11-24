import { contribute, CurrentInvocation, defineOperation, definePlugin, invoke, Verdict } from '@maocode/kernel'
import { notificationsTerminal } from '@maocode/inbox/contracts'
import { Effect, Ref, Schema } from 'effect'

/** A journal of what the demo tool wrote, kept outside `setup` so it survives a kernel generation. */
const journal = Ref.makeUnsafe<ReadonlyArray<string>>([])

/**
 * The one tool the agent may call in the dev app. It is a real operation with a real `ask` guard, so the approval
 * card in the UI is the kernel's `ApprovalRequired`, not a UI invented state.
 */
export const demoWrite = defineOperation({
  id: 'demo.write',
  kind: 'mutation',
  description: 'Appends a note to the demo journal. Runs only when the user asked; a human must approve the call.',
  input: Schema.Struct({ text: Schema.String }),
  output: Schema.Struct({ written: Schema.String }),
})

/**
 * Stands in for a dev server printing a terminal notification escape (OSC 777): the same `notifications.terminal` call
 * the processes plugin makes, so the dev app can show a thread's unread badge without a real process.
 */
export const demoNotify = defineOperation({
  id: 'demo.notify',
  kind: 'mutation',
  description: 'Records a notification from the demo dev server in the inbox, on the calling thread. Runs only when the user asked.',
  input: Schema.Struct({ title: Schema.String, body: Schema.String }),
  output: Schema.Struct({ recorded: Schema.Int }),
})

export const demoToolsPlugin = definePlugin({
  id: 'demo-tools',
  version: '1.0.0',
  operations: [demoWrite, demoNotify],
  setup: Effect.succeed([
    contribute(demoNotify).impl({
      name: 'inbox',
      strength: 'default',
      run: input =>
        Effect.gen(function* () {
          const thread = (yield* CurrentInvocation).scope.thread
          const recorded = yield* invoke(notificationsTerminal, {
            source: { kind: 'process', id: 'dev-server' },
            ...(thread === undefined ? {} : { thread }),
            notifications: [{ title: input.title, body: input.body }],
          }).pipe(Effect.orDie)
          return { recorded: recorded.items.length }
        }),
    }),
    contribute(demoWrite).impl({
      name: 'journal',
      strength: 'default',
      run: input =>
        Effect.as(
          Ref.update(journal, notes => [...notes, input.text]),
          { written: input.text },
        ),
    }),
    contribute(demoWrite).admit({
      name: 'ask-before-write',
      guard: () => Effect.succeed(Verdict.ask('demo.write appends to the demo journal; approve this call to let the turn continue.')),
    }),
  ]),
})
