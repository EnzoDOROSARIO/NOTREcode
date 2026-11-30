import { describe, expect, it } from '@effect/vitest'
import { webScreenshots, WebScreenshots } from '../src/checks/web-screenshots.ts'

/**
 * plans/17 W7's rule, proven on a fixture instead of on the suite the check spawns: a run's `rewritten` lines are drift,
 * `kept` is the only green verdict, and the report names every PNG that drifted. The fixture is the shape vitest prints
 * — its own prefixes, then the writer's `kept <file> (<share>)` or `rewritten <file> (<share or why>)` line.
 */
const kept = (name: string, share = '0.0000') => `\u001b[22m\u001b[39mkept ${name} (${share})`
const rewritten = (name: string, detail: string) => `\u001b[22m\u001b[39mrewritten ${name} (${detail})`

/** What a clean run looks like: the reporter's own lines around two pictures the writer left alone. */
const cleanRun = [
  'stdout | apps/web/test/web.system.test.ts > maocode web app > picks a model, steers a running turn',
  kept('desktop-01-empty.png'),
  kept('desktop-02-conversation.png', '0.0004'),
  'Test Files  1 passed (1)',
].join('\n')

/** Drift: the writer compared two pictures and moved more than its 0.1 % threshold. */
const driftRun = [
  'stdout | apps/web/test/web.system.test.ts > maocode web app > picks a model, steers a running turn',
  kept('desktop-01-empty.png'),
  rewritten('desktop-02-conversation.png', '0.4312'),
  rewritten('phone-02-conversation.png', 'missing'),
].join('\n')

describe('the screenshots-current check', () => {
  it('reads a clean run as every picture kept, and nothing drifted', () => {
    const verdict = WebScreenshots.verdict(cleanRun)
    expect(verdict.kept).toEqual(['desktop-01-empty.png', 'desktop-02-conversation.png'])
    expect(verdict.rewritten).toEqual([])
    expect(WebScreenshots.drift(verdict)).toBe('')
  })

  it('turns a "compared above threshold" into drift, naming the PNG and the share the writer measured', () => {
    const verdict = WebScreenshots.verdict(driftRun)
    expect(verdict.kept).toEqual(['desktop-01-empty.png'])
    expect(WebScreenshots.drift(verdict)).toBe('desktop-02-conversation.png (0.4312), phone-02-conversation.png (missing)')
  })

  it('reports drift as a failure, since only an empty rewrite list is current', () => {
    expect(WebScreenshots.verdict(driftRun).rewritten.length).toBe(2)
    expect(WebScreenshots.verdict(cleanRun).rewritten.length).toBe(0)
  })

  it('proves nothing from a run that reported no picture at all', () => {
    const verdict = WebScreenshots.verdict('Test Files  1 passed (1)\n      Tests  1 passed (1)')
    expect(verdict.kept).toEqual([])
    expect(verdict.rewritten).toEqual([])
  })

  it('leaves the suite it spawns named once, so the check and the report agree on the file', () => {
    expect(WebScreenshots.testFile).toBe('apps/web/test/web.system.test.ts')
  })

  it('closes the row it names, and pins the one host whose fonts the committed pictures were captured on', () => {
    expect(webScreenshots.id).toBe('web/screenshots-current')
    expect(webScreenshots.ledger).toBe('W7')
    expect(webScreenshots.requires.platforms).toEqual(['linux'])
  })
})
