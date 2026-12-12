import { describe, expect, it } from '@effect/vitest'
import { TallyWriter } from '../tally.ts'

/**
 * The tally is the burst's only success measure, so it may not round up: a row says `queued` until the landing queue's
 * own ledger says the line was pushed. Today's Flash burst file is the shape reproduced here — one row per original
 * commit, AS-IS / FIX / DROP with its reason, landed only when the ledger agrees.
 */

const row = (overrides: Partial<Parameters<typeof TallyWriter.markdownOf>[0]['tally']['rows'][number]> = {}) => ({
  commit: '4282841d9867',
  title: 'docs(vision): record the jj phone graph',
  line: 'l-burst-docs',
  outcome: 'AS-IS' as const,
  notes: '',
  ...overrides,
})

const tally = (rows: ReadonlyArray<ReturnType<typeof row>>) => ({
  version: 1 as const,
  title: 'Flash burst tally',
  date: '2026-12-12',
  integrator: 'integ78',
  strategy: 'a fast burst of cheap executors, one strong integrator, no checks per executor',
  rows,
})

/** `ledger.tsv`: `<seq> <time> <branch> <state> <detail>`, tab separated, append-only; the last event is the state. */
const ledger = (...events: ReadonlyArray<ReadonlyArray<string>>) => events.map(event => event.join('\t')).join('\n')

describe('burst tally', () => {
  it('reads the landing ledger and keeps the last event per line', () => {
    const entries = TallyWriter.ledgerOf(
      ledger(['1', '21:14', 'l-burst-docs', 'queued', 'in a batch of 4'], ['2', '21:22', 'l-burst-docs', 'pushed', 'abc123456789']),
    )
    expect(entries).toHaveLength(2)
    expect(TallyWriter.stateOf({ entries, line: 'l-burst-docs' })).toEqual({ state: 'pushed', sha: 'abc123456789' })
    expect(TallyWriter.stateOf({ entries, line: 'l-not-queued' })).toBeNull()
  })

  it('says queued, never landed, until the ledger says the line was pushed', () => {
    const status = TallyWriter.statusOf({
      row: row(),
      entries: TallyWriter.ledgerOf(ledger(['1', '21:14', 'l-burst-docs', 'running', 'gate 3m56s'])),
    })
    expect(status).toEqual({ state: 'queued', label: 'queued', sha: null })
  })

  it('counts a line landed only on a pushed ledger event, with the pushed sha', () => {
    const status = TallyWriter.statusOf({
      row: row(),
      entries: TallyWriter.ledgerOf(ledger(['1', '21:14', 'l-burst-docs', 'refused', 'tests red'], ['2', '21:22', 'l-burst-docs', 'pushed', 'abcdef123456'])),
    })
    expect(status).toEqual({ state: 'landed', label: 'landed', sha: 'abcdef123456' })
  })

  it('renders a row as queued or landed by the ledger, and a DROP as dropped', () => {
    const markdown = TallyWriter.markdownOf({
      tally: tally([
        row(),
        row({ commit: '111111111111', line: 'l-burst-fix', outcome: 'FIX', notes: 'oxfmt table widths' }),
        row({ commit: '222222222222', line: null, outcome: 'DROP', notes: 'duplicate of 4282841d9867' }),
      ]),
      entries: TallyWriter.ledgerOf(ledger(['2', '21:22', 'l-burst-docs', 'pushed', 'abcdef123456'])),
    })
    expect(markdown).toContain('# Flash burst tally — 2026-12-12 (integrator `integ78`)')
    expect(markdown).toContain('| Commit (orig) | Title | Line | Outcome | Notes |')
    expect(markdown).toContain('| 4282841d9867 | docs(vision): record the jj phone graph | l-burst-docs | landed · AS-IS |  |')
    expect(markdown).toContain('| 111111111111 | docs(vision): record the jj phone graph | l-burst-fix | queued · FIX | oxfmt table widths |')
    expect(markdown).toContain('| 222222222222 | docs(vision): record the jj phone graph | — | DROP | duplicate of 4282841d9867 |')
  })

  it('refuses a FIX or a DROP without its reason, and an AS-IS row that never reached a line', () => {
    expect(TallyWriter.refusalOf(tally([row({ outcome: 'FIX' })]))?.message).toContain('FIX needs its reason')
    expect(TallyWriter.refusalOf(tally([row({ line: null, outcome: 'DROP' })]))?.message).toContain('DROP needs its reason')
    expect(TallyWriter.refusalOf(tally([row({ line: null })]))?.message).toContain('never reached a landing line')
    expect(TallyWriter.refusalOf(tally([row()]))).toBeNull()
  })

  it('escapes a pipe and keeps one commit to one row', () => {
    expect(TallyWriter.markdownOf({ tally: tally([row({ title: 'fix(web): a | b' })]), entries: [] })).toContain('a \\| b')
    expect(TallyWriter.refusalOf(tally([row(), row({ title: 'the same commit twice' })]))?.message).toContain('two rows')
  })
})
