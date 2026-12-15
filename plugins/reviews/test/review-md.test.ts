import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentRun } from '@notrecode/agent-loop'
import { Kernel } from '@notrecode/kernel/kernel-service'
import type { ModelRequest } from '@notrecode/models/contracts'
import { Effect, FileSystem, Path } from 'effect'
import { reviewsGet, reviewsList } from '../src/index.ts'
import { lastUserText, scratch, session, startThread, untilState } from './harness.ts'

const reviewIdOf = (request: ModelRequest) => /reviewId "([^"]+)"/.exec(lastUserText(request))?.[1] ?? 'missing'

describe('REVIEW.md files', () => {
  it.live(
    'the reviewer follows the root REVIEW.md and the folder ones above the changed files, and the review names them',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        for (const folder of ['src/lib', 'docs']) yield* fs.makeDirectory(path.join(dirs.workspace, folder), { recursive: true })
        yield* dirs.write('REVIEW.md', 'Root rule: every new file ends with a newline.\n')
        yield* dirs.write('src/REVIEW.md', 'Src rule: no default exports.\n')
        yield* dirs.write('src/lib/keep.txt', 'kept\n')
        yield* dirs.write('docs/REVIEW.md', 'Docs rule: British spelling.\n')
        const prompts: Array<string> = []
        yield* session(
          {
            home: dirs.home,
            workspace: dirs.workspace,
            reviews: { mode: 'agent' },
            agentLoop: { agents: [{ id: 'reviewer', model: 'scripted/default', tools: ['reviews.submit', 'fs.read'], systemPrompt: 'Review.' }] },
            turns: [
              { toolCalls: [{ name: 'fs_write', params: { path: 'src/lib/c.txt', content: 'alpha beta\n' } }] },
              { text: ['wrote src/lib/c.txt'] },
              request => {
                prompts.push(lastUserText(request))
                return { toolCalls: [{ name: 'reviews_submit', params: { reviewId: reviewIdOf(request), decision: 'accept', summary: 'fine' } }] }
              },
              { text: ['submitted'] },
            ],
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = yield* startThread('write src/lib/c.txt')
            const held = yield* kernel.invoke(agentRun, { threadId, wait: true })
            yield* untilState(held.runId, 'completed')

            const prompt = prompts[0] ?? ''
            const root = prompt.indexOf('Root rule: every new file ends with a newline.')
            const src = prompt.indexOf('Src rule: no default exports.')
            assert.isAtLeast(root, 0, 'the root REVIEW.md is in the reviewer prompt')
            assert.isAbove(src, root, 'the folder REVIEW.md comes after the root one, closest last')
            assert.notInclude(prompt, 'British spelling', 'a REVIEW.md in a folder the change does not touch stays out')

            const [summary] = yield* kernel.invoke(reviewsList, { threadId })
            const review = yield* kernel.invoke(reviewsGet, { reviewId: summary?.id ?? '' })
            assert.deepStrictEqual(review.guidelines, ['REVIEW.md', 'src/REVIEW.md'])
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    40_000,
  )
})
