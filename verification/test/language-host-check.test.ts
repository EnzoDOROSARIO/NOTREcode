import { describe, expect, it } from '@effect/vitest'
import { languageHostReloadRss, ReloadRss } from '../src/checks/language-host.ts'

/**
 * The failing-first fixtures of plans/17 LH4: the one line `packages/language-host/bench/reload-rss.ts` logs, verbatim
 * apart from the numbers. The measured run kept 29–144 KiB per reload (isolated TS 72) against 474 for a hot TS file, so
 * 300 KiB is a generation that is not being released.
 */
const line = (options: { readonly kind: string; readonly kib: number; readonly before: number; readonly after: number }) =>
  `${options.kind}: 100 reloads, heap+external ${options.before.toFixed(1)} -> ${options.after.toFixed(1)} MB (${options.kib} KiB per reload), RSS 60 -> 63 MB`

describe('reload rss', () => {
  it('reads the bench line into the numbers the bound is judged on', () => {
    const reading = ReloadRss.reading(line({ kind: 'lua', kib: 144, before: 12.3, after: 26.4 }))
    expect(reading).toMatchObject({ kind: 'lua', reloads: 100, kibPerReload: 144 })
    expect(reading?.beforeMb).toBeCloseTo(12.3)
    expect(reading?.afterMb).toBeCloseTo(26.4)
  })

  it('finds the line among the runtime`s other output, behind Effect`s logger prefix', () => {
    const output = ['some warning', `[12:12:54.658] INFO (#1): ${line({ kind: 'wasm', kib: 29, before: 20, after: 22.8 })}`, 'a final note'].join('\n')
    expect(ReloadRss.reading(output)?.kind).toBe('wasm')
  })

  it('reads the run measured on 2026-11-30 verbatim: lua, 100 reloads, 153 KiB per reload', () => {
    const measured = '[12:12:54.658] INFO (#1): lua: 100 reloads, heap+external 52.6 -> 67.5 MB (153 KiB per reload), RSS 141 -> 153 MB'
    const reading = ReloadRss.reading(measured)
    expect(reading).toMatchObject({ kind: 'lua', reloads: 100, kibPerReload: 153 })
    expect(reading?.beforeMb).toBeCloseTo(52.6)
    expect(reading?.afterMb).toBeCloseTo(67.5)
  })

  it('reports nothing for output the bench did not log, rather than guessing a zero', () => {
    expect(ReloadRss.reading('Error: the lua example is missing')).toBeUndefined()
  })

  it('fails 300 KiB per reload against the 256 KiB bound, and names both numbers', () => {
    const reading = ReloadRss.reading(line({ kind: 'lua', kib: 300, before: 12, after: 41.3 }))
    expect(reading).toBeDefined()
    if (reading === undefined) return
    const verdict = ReloadRss.judge(reading)
    expect(verdict.over).toBe(true)
    expect(verdict.line).toContain('300 KiB')
    expect(verdict.line).toContain('256 KiB')
    expect(verdict.line).toContain('(over)')
  })

  it('passes the worst measured kind at 144 KiB, and the isolated TS at 72', () => {
    for (const [kind, kib] of [
      ['lua', 144],
      ['isolated', 72],
    ] as const) {
      const reading = ReloadRss.reading(line({ kind, kib, before: 12, after: 26 }))
      if (reading === undefined) throw new Error('the fixture line must parse')
      const verdict = ReloadRss.judge(reading)
      expect(verdict.over).toBe(false)
      expect(verdict.line).toContain(`(${kib} KiB`)
      expect(verdict.line).not.toContain('(over)')
    }
  })

  it('never fails a generation that released memory: a negative rate is under the bound', () => {
    const reading = ReloadRss.reading(line({ kind: 'stdio', kib: -4, before: 40, after: 39.6 }))
    if (reading === undefined) throw new Error('the fixture line must parse')
    expect(ReloadRss.judge(reading).over).toBe(false)
  })

  it('gates the four kinds whose generations drain, and not the hot TS file', () => {
    expect(ReloadRss.kinds).toEqual(['isolated', 'lua', 'wasm', 'stdio'])
    expect(ReloadRss.boundKib).toBe(256)
    expect(ReloadRss.kinds).not.toContain('ts')
  })

  it('declares the check plans/17 LH4 closes: 100 reloads per kind, machine cost, the row it answers', () => {
    expect(languageHostReloadRss).toMatchObject({ id: 'language-host/reload-rss', cost: 'machine', slow: true, ledger: 'LH4' })
    expect(languageHostReloadRss.requires.binaries).toEqual(['python3'])
    expect(ReloadRss.reloads).toBe(100)
  })

  it('lists only the kinds over the bound', () => {
    const readings = ['isolated', 'lua', 'wasm', 'stdio']
      .map((kind, index) => ReloadRss.reading(line({ kind, kib: [72, 300, 29, 512][index] ?? 0, before: 12, after: 26 })))
      .filter(reading => reading !== undefined)
    expect(ReloadRss.misses(readings.map(reading => ReloadRss.judge(reading))).map(verdict => verdict.kind)).toEqual(['lua', 'stdio'])
  })
})
