import { contribute, defineOperation, definePlugin, Verdict } from '@maocode/kernel'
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

export const demoToolsPlugin = definePlugin({
  id: 'demo-tools',
  version: '1.0.0',
  operations: [demoWrite],
  setup: Effect.succeed([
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
