import type { Message } from '@notrecode/threads/contracts'
import { emptyLive, timelineItems, type TimelineInput } from '../../../apps/tui/src/app/timeline.ts'

const count = Number(process.argv[2] ?? 1000)
const messages: Array<Message> = Array.from({ length: count }, (_, index) => ({
  id: `m-${index}`,
  thread: 't1',
  seq: index,
  parts: [{ _tag: 'Text', text: `Message ${index}: ${'representative transcript text '.repeat(5)}` }],
  author: { id: index % 2 === 0 ? 'local' : 'agent:assistant', kind: index % 2 === 0 ? 'human' : 'agent', installation: null },
  onBehalfOf: null,
  correlationId: 'c',
  at: 0,
}))
const input: TimelineInput = { messages, live: emptyLive, toolStatus: {}, me: 'local', busy: false, steers: {} }
for (let index = 0; index < 20; index++) timelineItems(input)
const samples = Array.from({ length: 100 }, () => {
  const start = performance.now()
  const result = timelineItems(input)
  if (result.length !== count) throw new Error(`Expected ${count} items, got ${result.length}`)
  return performance.now() - start
}).sort((left, right) => left - right)
console.log(JSON.stringify({ count, samples: samples.length, medianMs: samples[50], p95Ms: samples[95] }))
