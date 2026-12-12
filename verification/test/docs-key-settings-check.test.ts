import { describe, expect, it } from '@effect/vitest'
import { DocsKeySettings, docsKeySettings, type RegistryDefault } from '../src/checks/docs-key-settings.ts'

/**
 * The pure half of `verification/src/checks/docs-key-settings.ts` (plans/17 DOC4): fixture markdown in, verdict out. The
 * check around it only reads `docs/catalog/*.md` and boots `notre config schema --json` into the same judge.
 */

const page = (name: string, keySettings: string) => ({
  page: `docs/catalog/${name}.md`,
  markdown: `# ${name}\n\nA paragraph.\n\n## Use cases\n\n1. **Something**: use it.\n\n## Key settings\n\n${keySettings}\n`,
})

/** A registry that answers `defaults` for the keys it is given and "no default" for everything else. */
const registry = (defaults: Readonly<Record<string, RegistryDefault>>) => new Map(Object.entries(defaults))

describe('the literal defaults a catalog page states', () => {
  it('reads the four literal shapes the prose uses, and nothing from the sections around it', () => {
    const stated = DocsKeySettings.stated([
      page(
        'threads',
        [
          '1. `threads.settleAfterHours`: how long a thread may sit (default 24).',
          '2. `threads.autoArchive`: archive on turn end (default on), or keep it.',
          '3. `notification-os.kinds`: the kinds that pop up (default `web.access-request`).',
          '4. `decide.maxOutputTokens`: a verdict budget (default 1 000), because a verdict is a line.',
          '5. `threads.archiveAfterDays`: no default is stated here.',
        ].join('\n'),
      ),
    ])
    expect(stated).toEqual([
      { page: 'docs/catalog/threads.md', key: 'threads.settleAfterHours', stated: 24 },
      { page: 'docs/catalog/threads.md', key: 'threads.autoArchive', stated: true },
      { page: 'docs/catalog/threads.md', key: 'notification-os.kinds', stated: 'web.access-request' },
      { page: 'docs/catalog/threads.md', key: 'decide.maxOutputTokens', stated: 1000 },
    ])
  })

  it('skips prose with no value in it, and reads the literal a longer sentence leads with', () => {
    const stated = DocsKeySettings.stated([
      page(
        'drop',
        [
          '1. `drop.maxBytes`: the largest drop (20 MiB by default, never above the store limit).',
          '2. `drop.ttlSeconds`: how long (default: one day).',
          '3. `keep-awake.mode`: `auto` (default) holds only while watched work runs.',
          '4. `team.commitTrailers`: add trailers (default on; thread scope too).',
        ].join('\n'),
      ),
    ])
    expect(stated).toEqual([{ page: 'docs/catalog/drop.md', key: 'team.commitTrailers', stated: true }])
  })

  it('stops at the next heading and reads nothing above its own', () => {
    const stated = DocsKeySettings.stated([
      {
        page: 'docs/catalog/short.md',
        markdown: '## Use cases\n\n1. `a.b` is on (default 3).\n\n## Key settings\n\n1. `a.c`: (default off).\n\n## Anything after\n\n1. `a.d`: (default 7).\n',
      },
    ])
    expect(stated).toEqual([{ page: 'docs/catalog/short.md', key: 'a.c', stated: false }])
  })
})

describe('the verdict plans/17 DOC4 rests on', () => {
  it('passes a page whose stated default is the schema default, and counts what it compared', () => {
    const verdict = DocsKeySettings.judge({
      pages: [page('threads', '1. `threads.settleAfterHours`: how long (default 24).\n2. `threads.autoArchive`: (default on).')],
      defaults: registry({
        'threads.settleAfterHours': { hasDefault: true, default: 24 },
        'threads.autoArchive': { hasDefault: true, default: true },
      }),
    })
    expect(verdict.wrong).toEqual([])
    expect(verdict.unconfirmed).toEqual([])
    expect(DocsKeySettings.line(verdict)).toBe(
      "2 of the 2 literal defaults the catalog pages state match the plugin's config.schema default; 0 name a default the schema does not annotate",
    )
  })

  it('fails the page when the default changed: the same drift a copy of threads.md with 48 would show', () => {
    const verdict = DocsKeySettings.judge({
      pages: [page('threads', '1. `threads.settleAfterHours`: how long (default 48).')],
      defaults: registry({ 'threads.settleAfterHours': { hasDefault: true, default: 24 } }),
    })
    expect(verdict.wrong).toEqual([{ page: 'docs/catalog/threads.md', key: 'threads.settleAfterHours', stated: 48, schema: 24 }])
  })

  it('fails a changed boolean and a changed string too, not only numbers', () => {
    const verdict = DocsKeySettings.judge({
      pages: [page('team', '1. `team.enabled`: (default on).\n2. `notification-os.kinds`: (default `web.other`).')],
      defaults: registry({
        'team.enabled': { hasDefault: true, default: false },
        'notification-os.kinds': { hasDefault: true, default: 'web.access-request' },
      }),
    })
    expect(verdict.wrong.map(wrong => [wrong.key, wrong.stated, wrong.schema])).toEqual([
      ['team.enabled', true, false],
      ['notification-os.kinds', 'web.other', 'web.access-request'],
    ])
  })

  it('reports a setting the schema annotates no default for as unconfirmed, never as a failure', () => {
    const verdict = DocsKeySettings.judge({
      pages: [page('agent-plan', '1. `agent-plan.historyLimit`: how many writes (default 200).')],
      defaults: registry({ 'agent-plan.historyLimit': { hasDefault: false, default: null } }),
    })
    expect(verdict.wrong).toEqual([])
    expect(verdict.unconfirmed).toEqual([{ page: 'docs/catalog/agent-plan.md', key: 'agent-plan.historyLimit', stated: 200 }])
    expect(DocsKeySettings.line(verdict)).toContain('0 of the 1 literal defaults')
  })

  it('reports a key the registry does not list at all as unconfirmed, once per statement', () => {
    const verdict = DocsKeySettings.judge({
      pages: [page('nowhere', '1. `nowhere.setting`: (default 3).'), page('threads', '1. `threads.settleAfterHours`: (default 24).')],
      defaults: registry({ 'threads.settleAfterHours': { hasDefault: true, default: 24 } }),
    })
    expect(verdict.unconfirmed.map(each => each.key)).toEqual(['nowhere.setting'])
    expect(verdict.wrong).toEqual([])
  })
})

describe('the check the runner registers for plans/17 DOC4', () => {
  it('is the DOC4 row, free to run, and has nothing to skip for', () => {
    expect(docsKeySettings.id).toBe('docs/key-settings')
    expect(docsKeySettings.ledger).toBe('DOC4')
    expect(docsKeySettings.cost).toBe('none')
    expect(docsKeySettings.requires).toEqual({})
  })
})
