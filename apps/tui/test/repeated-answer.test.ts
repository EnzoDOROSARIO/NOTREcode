import { describe, expect, it } from '@effect/vitest'
import type { Message, Thread } from '@notrecode/threads/contracts'
import type { Model } from '../src/app/model.ts'
import { TuiModel } from '../src/app/model.ts'
import { darkTheme } from '../src/app/theme.ts'
import { Update } from '../src/app/update.ts'
import { view } from '../src/app/view.ts'
import { Canvas } from '../src/render/screen.ts'

/**
 * A model with nothing reachable answers every turn with the same paragraph (the offline fallback, `plugins/models`).
 * A transcript that prints it again per turn buries the answer the user needs once — and the failure banner above it
 * already names the fix — so the repeat is drawn as one line. Every item keeps a row, so the timeline can still select
 * and click it.
 */

const human = { id: 'local', kind: 'human' as const, installation: null }
const agent = { id: 'agent:default', kind: 'agent' as const, installation: null }

const thread: Thread = {
  id: 't1',
  title: 'What does this project do?',
  project: null,
  createdBy: human,
  createdAt: 0,
  updatedAt: 0,
  archivedAt: null,
  forkedFrom: null,
  importedFrom: null,
}

const message = (seq: number, author: typeof human | typeof agent, text: string): Message => ({
  id: `m${seq}`,
  thread: 't1',
  seq,
  parts: [{ _tag: 'Text', text }],
  author,
  onBehalfOf: null,
  correlationId: 'c',
  at: 0,
})

const disclaimer =
  'No model account is set up yet, so this is the offline fallback answering. Run `notre setup` to adopt a login or add an API key, then ask again.'

const model = (messages: ReadonlyArray<Message>, change: Partial<Model> = {}): Model => ({
  ...TuiModel.initial({ width: 80, height: 24, channel: 'local' }),
  connection: 'ready',
  me: 'local',
  threads: [thread],
  selected: 't1',
  messages,
  focus: 'timeline',
  ...change,
})

const rendered = (start: Model): string => Canvas.toPlainText(view(start, darkTheme).screen)
const occurrences = (text: string, needle: string) => text.split(needle).length - 1

describe('a repeated answer', () => {
  it('is drawn once, and every turn keeps a row the timeline can still select', () => {
    const answered = model([
      message(1, human, 'What does this project do?'),
      message(2, agent, disclaimer),
      message(3, human, 'and again?'),
      message(4, agent, disclaimer),
    ])
    const text = rendered(answered)
    expect(occurrences(text, 'offline fallback answering')).toBe(1)
    expect(text).toContain('the same answer as above')
    const items = view(answered, darkTheme).hits.flatMap(hit => (hit.target._tag === 'Item' ? [hit.target.index] : []))
    expect([...new Set(items)].sort()).toEqual([0, 1, 2, 3])
  })

  it('a different answer is still drawn in full', () => {
    const answered = model([
      message(1, human, 'What does this project do?'),
      message(2, agent, disclaimer),
      message(3, human, 'then?'),
      message(4, agent, 'It is a coding agent harness.'),
    ])
    const text = rendered(answered)
    expect(text).toContain('offline fallback answering')
    expect(text).toContain('It is a coding agent harness.')
    expect(text).not.toContain('the same answer as above')
  })

  it('the failure banner clears once a turn completes, so it never describes the previous turn', () => {
    const failed = model([message(1, human, 'hi')], {
      error: 'AgentModelMissing → Run `notre setup` to connect a model',
      run: { runId: 'r1', state: 'running', step: 1 },
    })
    expect(rendered(failed)).toContain('! AgentModelMissing')
    const ended = Update.apply(failed, { _tag: 'RunState', runId: 'r1', state: 'completed', reason: null }).model
    expect(ended.error).toBe('')
    expect(rendered(ended)).not.toContain('! AgentModelMissing')
  })
})
