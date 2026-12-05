import { whenLoaded } from '@maocode/kernel'
import { exposeTools } from '@maocode/mcp/contracts'
import { evalsEstimate, evalsResults, evalsRun, evalsTasks } from './contracts.ts'

const summaryLines = {
  each: 'summary',
  lines: [
    '{config}\tscore {score|fixed:2}\t{passed}/{runs} passed\t{costMicros} µ$ (+{judgeCostMicros} µ$ judge)\t{inputTokens} in\t{outputTokens} out\t{millis} ms',
  ],
}
const resultLines = {
  each: 'results',
  lines: ['{task}\t{config}\tscore {score|fixed:2}/{threshold}\tpass {pass}\t{costMicros} µ$\t{inputTokens}/{outputTokens} tokens\t{millis} ms\t{detail}'],
}

/** Evals on every channel: agent tools, MCP tools and `mao evals tasks|estimate|run|results`. */
export const exposures = whenLoaded(
  exposeTools({
    name: 'evals',
    entries: [
      { _tag: 'Tool', operation: evalsTasks.id, render: { _tag: 'Text', lines: [{ each: '', lines: ['{id}\t{title}'], empty: 'no eval tasks' }] } },
      {
        _tag: 'Tool',
        operation: evalsEstimate.id,
        render: {
          _tag: 'Text',
          lines: [
            { each: 'runs', lines: ['{task}\t{config}\t{estimateMicros} µ$'] },
            'total {totalMicros} µ$ (judge {judgeMicros} µ$) · per-run budget {budgetMicros} µ$',
            { each: 'refusals', lines: ['refused: {.}'] },
          ],
        },
      },
      { _tag: 'Tool', operation: evalsRun.id, render: { _tag: 'Text', lines: ['eval {evalId}', resultLines, summaryLines] } },
      {
        _tag: 'Tool',
        operation: evalsResults.id,
        render: { _tag: 'Text', lines: ['eval {evalId}{evalId|missing:none yet; mao evals estimate, then mao evals run}', resultLines, summaryLines] },
      },
    ],
  }),
)
