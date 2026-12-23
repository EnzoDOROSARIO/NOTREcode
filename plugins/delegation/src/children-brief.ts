import type { RenderSpec } from '@notrecode/runtime-contracts/exposure-presentation'

/**
 * `notre agent children --brief`: one row per child, what an orchestrator otherwise cut out of the JSON with jq. What the
 * child does now, where its latest turn was routed, how long ago it made a step, what it waits for, how many messages it
 * has not read and the first line of its last answer.
 */
export const childrenBrief: RenderSpec = {
  _tag: 'Text',
  lines: [
    {
      each: '',
      empty: 'no subagent on this thread',
      lines: [
        '{threadId|head:8} {title|brief:24|pad:24} {current|pad:8} {account|default:-} {model|default:-} step {lastStepAt|ago|default:-}[[ · waits for: {waitingOn|brief:60}]][[ · {unreadMail|unless:0} unread]] · {result|firstLine|brief:60|default:-}',
      ],
    },
  ],
}
