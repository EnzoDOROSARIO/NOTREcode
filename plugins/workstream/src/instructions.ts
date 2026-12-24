import { instructionsResolve } from '@notrecode/instructions/contracts'
import { contribute } from '@notrecode/kernel/contribution'
import { ContentHash } from '@notrecode/kernel/hash'
import { Effect } from 'effect'

/**
 * What every agent is told while workstreams are on (owner, 2026-12-23: "if u cant do somth right now then we need to
 * fill workstream items; maybe this should be part of the workstream plugin provided instructions"). Every turn pays for
 * it, so it is one rule for work put off, one for work finished, and how to follow them.
 */
export const putOffInstructions = [
  '## Work you put off',
  '',
  'When you leave work for later (a follow-up, a part you skipped, something blocked), record it in the same turn, before you report. A line in your reply or in a mail is not a record.',
  '- Add `- [ ] <what is left to do> ^<id>` to the work file of the plan it belongs to (a new id: 8 lowercase letters or digits, without i, l, o or u), and name the id of the ask it comes from in that line.',
  '- With no such file, record the message of the person who asked with `workstream.asks.capture` (`apply: true`). Only a person’s words are an ask.',
  '- Link this thread to it with `workstream.link`, and name its id in your report.',
  'Look first: `workstream.board` shows what is already recorded, and a second line for the same work is noise.',
  '',
  '## Work you finished',
  '',
  'When the work of an ask linked to this thread is finished and checked, mark it with `workstream.asks.built` (`apply: true`) before you report, committed or not. Until then the person reads it as in progress.',
].join('\n')

/** Adds the rule to every resolution, as a global document of its own. */
export const workstreamInstructions = contribute(instructionsResolve).finalize({
  name: 'workstream-put-off',
  map: output =>
    Effect.succeed({
      ...output,
      documents: [
        ...output.documents,
        {
          path: 'notrecode:workstream',
          scope: 'global' as const,
          content: putOffInstructions,
          reason: { _tag: 'Contributed' as const, plugin: 'workstream' },
          hash: ContentHash.short(putOffInstructions),
        },
      ],
    }),
})
