// @vitest-environment happy-dom
import { describe, it, expect } from '@effect/vitest'
import { DraftQuestions } from '../src/ui/draft-questions.ts'
import { DraftNames, type ThingMark } from '../src/ui/draft-names.ts'

const mark = (id: string): ThingMark => ({ kind: 'thread', start: 0, end: 6, sure: false, options: [{ kind: 'thread', label: 'Orchid', id }] })
describe('draft questions', () => {
  it('never sends a workspace lookup without a scoped thread', () => {
    expect(DraftQuestions.fileInput('')).toBeNull()
    expect(DraftQuestions.fileInput('b')).toEqual({ thread: 'b', limit: 20000 })
  })
  it('refuses Yes during composition even when the matched words have not changed', () => {
    expect(DraftQuestions.canPress(true, 'orchid', 'orchid')).toBe(false)
    expect(DraftQuestions.canPress(false, 'orchid', 'orchid')).toBe(true)
  })
  it('silences the phrase despite candidate reorder without silencing a different phrase', () => {
    const key = DraftQuestions.key(mark('a'), 'orchid')
    expect(DraftQuestions.key(mark('b'), 'orchid')).toBe(key)
    expect(DraftQuestions.key(mark('a'), 'violet')).not.toBe(key)
  })
  it('keeps the question budget across mode remounts for the same draft', () => {
    const editor = document.createElement('div')
    const first = DraftQuestions.forEditor(editor, 'a')
    first.asked.add('one')
    first.asked.add('two')
    expect(DraftQuestions.forEditor(editor, 'a').asked.size).toBe(2)
    expect(DraftQuestions.forEditor(editor, 'b').asked.size).toBe(0)
  })
  it('reuses ranked matches when editing after a shared title word', () => {
    const names = new DraftNames({ files: [], parts: [], threads: Array.from({ length: 25 }, (_, i) => ({ id: String(i), label: 'Orchid migration ' + i })) })
    const options = (text: string) => names.read(text).flatMap(m => (m.kind === 'thread' ? [m.options] : []))[0]
    const first = options('orchid thread now')
    expect(first).toHaveLength(4)
    expect(options('orchid thread today')).toBe(first)
    names.setThreads([])
    expect(options('orchid thread today')).toBeUndefined()
  })
})
