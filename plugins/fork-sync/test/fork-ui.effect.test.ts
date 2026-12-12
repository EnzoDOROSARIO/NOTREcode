import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { IslandEvents } from '@notrecode/web-plugin'
import { Effect } from 'effect'
import type { ForkStatus, SyncPreview, UpstreamRevision } from '../src/contracts.ts'
import { forkChip, forkSettingsSection } from '../src/ui-metadata.ts'
import { AskSync, FetchUpstream, ForkCardMessage, ForkCardNoDeps, LoadFork, PreviewSync, RunSync } from '../src/ui/fork-card.ts'
import { ForkChipMessage, ForkChipNoDeps, LoadDue } from '../src/ui/fork-chip.ts'

/**
 * Owner round 26 (item 5): Settings › General › Fork (GitHub's Sync fork box) and the status bar's `Upstream · N`, the
 * update chip's fork variant.
 */

const change = (short: string, subject: string, kind: UpstreamRevision['kind']): UpstreamRevision => ({
  commit: `${short}${'0'.repeat(32)}`,
  short,
  subject,
  author: 'Ada',
  at: 1_764_000_000_000,
  kind,
  visible: kind !== 'other',
})

const status = (over: Partial<ForkStatus> = {}): ForkStatus => ({
  kind: 'fork',
  checkout: { directory: '/srv/notrecode', vcs: 'git', head: 'a1b2c3d4' },
  remotes: [
    { name: 'origin', url: 'git@github.com:ada/notrecode.git' },
    { name: 'upstream', url: 'https://github.com/astahmer/notrecode.git' },
  ],
  upstream: { remote: 'upstream', url: 'https://github.com/astahmer/notrecode.git', branch: 'main', present: true },
  fetched: true,
  ahead: 1,
  behind: 3,
  base: 'f00dbabe',
  releases: ['v0.2.0'],
  changes: [
    change('c3', 'docs: release notes', 'other'),
    change('b2', 'fix(security): escape served paths', 'security'),
    change('a1', 'feat(web): tab hovercards', 'feat'),
  ],
  userVisible: 2,
  due: true,
  reasons: [
    { kind: 'security', text: '1 security fix landed upstream' },
    { kind: 'release', text: 'Upstream released v0.2.0' },
  ],
  next: null,
  commands: ['cd /srv/notrecode', 'git fetch upstream', 'git merge upstream/main'],
  ...over,
})

const clean: SyncPreview = {
  method: 'merge',
  ahead: 1,
  behind: 3,
  files: 3,
  installs: false,
  conflicts: [],
  blocked: null,
  plan: ['git merge --no-edit upstream/main'],
}

const part = (name: string) => Locator.attr('data-fork', name)
const action = (name: string) => Locator.attr('data-fork-action', name)

describe('fork-sync: the Settings card', () => {
  it('is a General section and a status bar item', () => {
    assert.deepInclude(forkSettingsSection, { group: 'harness', category: 'general', source: { _tag: 'Island', module: '@notrecode/fork-sync/ui/fork-card' } })
    assert.deepInclude(forkChip, { slot: 'statusbar.items', source: { _tag: 'Island', module: '@notrecode/fork-sync/ui/fork-chip' } })
  })

  it.effect('says what the checkout is, how far from upstream, why to sync, and the changelog by kind', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ForkCardNoDeps, {})
      s.expectHas(LoadFork.make())
        .expect(Locator.attr('id', 'fork-sync'))
        .toHaveAttribute('aria-busy', 'true')
        .resolve(LoadFork, ForkCardMessage.Loaded({ status: status() }))
        .expect(part('kind'))
        .toHaveText('Fork of upstream')
        .expect(part('headline'))
        .toHaveText('1 revision ahead of, 3 behind upstream/main')
        .expect(part('due'))
        .toHaveText('Sync suggested: 1 security fix landed upstream · Upstream released v0.2.0')
        .expect(Locator.inside(part('releases'), Locator.tag('li')))
        .toHaveCount(1)
        .expect(Locator.attr('data-fork-section', 'security'))
        .toHaveCount(1)
        .expect(Locator.attr('data-fork-change', 'feat'))
        .toHaveCount(1)
        // Sync waits for a preview that found nothing in its way.
        .expect(action('sync'))
        .toBeDisabled()
    }),
  )

  it.effect('fetches, previews, then syncs only after the person confirms', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ForkCardNoDeps, {})
      s.resolve(
        LoadFork,
        ForkCardMessage.Loaded({
          status: status({ fetched: false, ahead: 0, behind: 0, changes: [], releases: [], due: false, reasons: [], next: 'fetch it' }),
        }),
      )
        .expect(part('next'))
        .toHaveText('fetch it')
        .click(action('fetch'))
        .expectExact(FetchUpstream.make())
        .resolve(FetchUpstream, ForkCardMessage.Loaded({ status: status() }))
        .click(action('preview'))
        .expectExact(PreviewSync.make())
        .resolve(PreviewSync, ForkCardMessage.Previewed({ preview: clean }))
        .click(action('sync'))
        .expectExact(AskSync.make({ behind: 3, onto: 'upstream/main', method: 'merge' }))
        .resolve(AskSync, ForkCardMessage.ConfirmedSync())
        .expectExact(RunSync.make())
        .resolve(
          RunSync,
          ForkCardMessage.Synced({
            done: {
              method: 'merge',
              from: 'a1b2c3d4',
              to: 'e5f6a7b8',
              count: 3,
              next: ['notre serve'],
              status: status({ behind: 0, ahead: 2, due: false, reasons: [], changes: [], releases: [] }),
            },
          }),
        )
        .expect(part('done'))
        .toHaveText('Synced a1b2c3d4 → e5f6a7b8Restart notrecode to run the new code:notre serve')
    }),
  )

  it.effect('lists the files that would conflict and keeps Sync off', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ForkCardNoDeps, {})
      s.resolve(LoadFork, ForkCardMessage.Loaded({ status: status() }))
        .click(action('preview'))
        .resolve(PreviewSync, ForkCardMessage.Previewed({ preview: { ...clean, conflicts: ['README.md'], blocked: '1 file would conflict: README.md.' } }))
        .expect(Locator.inside(part('conflicts'), Locator.tag('li')))
        .toHaveText('README.md')
        .expect(part('blocked'))
        .toHaveText('1 file would conflict: README.md.')
        .expect(action('sync'))
        .toBeDisabled()
    }),
  )
})

describe('fork-sync: the status bar chip', () => {
  const chip = Locator.attr('data-fork-sync', 'chip')

  it.effect('draws nothing until a sync is due, then "Upstream · N" that opens Settings › Fork', () =>
    Effect.gen(function* () {
      const quiet = yield* HtmlScene.make(ForkChipNoDeps, {})
      quiet
        .expectHas(LoadDue.make())
        .resolve(LoadDue, ForkChipMessage.Loaded({ behind: 3, due: false, why: '' }))
        .expect(chip)
        .toBeAbsent()
      const due = yield* HtmlScene.make(ForkChipNoDeps, {})
      due
        .resolve(LoadDue, ForkChipMessage.Loaded({ behind: 3, due: true, why: 'Upstream released v0.2.0' }))
        .expect(chip)
        .toHaveText('Upstream · 3')
        .expect(chip)
        .toHaveAttribute('data-tip', 'Upstream released v0.2.0')
        .click(chip)
        .emitted(IslandEvents.RunCommand({ command: 'settings.section', input: { section: 'plugin:fork-sync' } }))
    }),
  )
})
