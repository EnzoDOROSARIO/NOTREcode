import type { FailureRead } from '@notrecode/web-testing'

/** What a failed browser session asks its server before it ends (`printFailureRecord`): the runner names the operations, the library knows none. */
export const failureReads: ReadonlyArray<FailureRead> = [
  { operation: 'runs.list', input: { limit: 10 }, threadField: 'threadId' },
  { operation: 'agent.queue.list', input: {}, threadField: 'threadId' },
  { operation: 'messages.list', input: { order: 'desc', limit: 5 }, threadField: 'thread' },
  // Of every thread: a scripted model answers in call order, so a call from elsewhere takes the answer a test waits for.
  { operation: 'usage.requests', input: { limit: 20 } },
]
