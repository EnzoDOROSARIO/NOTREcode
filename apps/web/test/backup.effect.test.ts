// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator, Story } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import type { BackupResult, RestorePlan } from '@maocode/runtime/backup-contracts'
import { Effect } from 'effect'
import { BackupMessage, BackupNoDeps, BackUp, PreviewRestore, Restore } from '../src/web/views/islands/backup-component.ts'

/**
 * The Backup section (`plans/ui-parity.md` §4.12): back up the installation now (`installation.backup`), and restore an
 * archive only after `installation.restorePreview` showed what it would overwrite — then behind a confirmation, because
 * `installation.restore` replaces files and the database.
 */

const backedUp = (over: Partial<BackupResult> = {}): BackupResult => ({
  archive: '/p/home/backups/maocode-20261126T201500Z.tar.gz',
  bytes: 48_213,
  sha256: 'a'.repeat(64),
  createdAt: 1_700_000_000_000,
  files: 12,
  database: { bytes: 1_048_576, migrations: 84 },
  artifacts: false,
  skipped: [],
  excluded: ['secret values: config keeps `secret:ALIAS` references and env var names only'],
  ...over,
})

const plan = (over: Partial<RestorePlan> = {}): RestorePlan => ({
  archive: '/p/home/backups/maocode-20261126T201500Z.tar.gz',
  home: '/p/home',
  fresh: false,
  createdAt: 1_700_000_000_000,
  sourceHome: '/p/home',
  verified: true,
  database: { target: '/p/home/data/maocode.sqlite', action: 'change', migrations: 84, atRestart: true },
  files: [
    { path: 'home/config.json', action: 'change' },
    { path: 'home/plugins/hello/plugin.ts', action: 'add' },
    { path: 'home/trust.json', action: 'unchanged' },
  ],
  skipped: [],
  excluded: [],
  applied: false,
  next: 'Restart the runtime; the staged database is swapped in at the next start.',
  ...over,
})

const button = (name: string) => HtmlLocator.role('button', { name })

describe('Backup on Effect UI', () => {
  it.effect('scene: before any backup it says where an archive goes', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BackupNoDeps, {})
      s.expect(Locator.text('No backup written from here yet')).toExist()
    }),
  )

  it.effect('scene: a failed backup shows why as an alert, and no empty state claims there is none', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BackupNoDeps, {})
      s.click(button('Back up now'))
        .expectExact(BackUp.make({}))
        .resolve(BackUp, BackupMessage.Failed({ message: 'BackupFailed: could not write the archive — check the free space of the target directory' }))
        .expect(HtmlLocator.role('alert'))
        .toHaveText('BackupFailed: could not write the archive — check the free space of the target directory')
        .expect(Locator.text('No backup written from here yet'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: Back up now writes an archive and hands it to the restore field', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BackupNoDeps, {})
      s.click(button('Back up now'))
        .expectExact(BackUp.make({}))
        .resolve(BackUp, BackupMessage.BackedUp({ result: backedUp() }))
        .expect(Locator.attr('data-backup-result', ''))
        .toExist()
        .expect(Locator.text('12 file(s) · 47.1 kB'))
        .toExist()
        .expect(Locator.text('/p/home/backups/maocode-20261126T201500Z.tar.gz'))
        .toExist()
        .expect(HtmlLocator.label('Archive'))
        .toHaveValue('/p/home/backups/maocode-20261126T201500Z.tar.gz')
    }),
  )

  it.effect('scene: Preview restore shows what it would change, and Restore asks first', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BackupNoDeps, {})
      s.type(HtmlLocator.label('Archive'), '/p/home/backups/maocode-20261126T201500Z.tar.gz')
        .click(button('Preview restore'))
        .expectExact(PreviewRestore.make({ archive: '/p/home/backups/maocode-20261126T201500Z.tar.gz' }))
        .resolve(PreviewRestore, BackupMessage.Previewed({ plan: plan() }))
        .expect(Locator.attr('data-restore-plan', ''))
        .toExist()
        .expect(Locator.text('checksums verified'))
        .toExist()
        .expect(Locator.text('1 added, 1 changed, 1 unchanged'))
        .toExist()
        .expect(Locator.text('replaced at the next start'))
        .toExist()
        // The confirmation names the archive and the fact that files and the database are replaced.
        .click(button('Restore'))
        .expect(Locator.attr('data-confirm', 'restore'))
        .toExist()
        .expect(Locator.text('/p/home/backups/maocode-20261126T201500Z.tar.gz'))
        .toExist()
        .click(Locator.attr('data-action', 'confirm'))
        .expectExact(Restore.make({ archive: '/p/home/backups/maocode-20261126T201500Z.tar.gz' }))
        .resolve(Restore, BackupMessage.Restored({ plan: plan({ applied: true }) }))
        .expect(Locator.text('Restart the runtime; the staged database is swapped in at the next start.'))
        .toExist()
        .expect(Locator.attr('data-confirm', 'restore'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: Cancel runs nothing, and a later archive starts from no plan', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BackupNoDeps, {})
      s.type(HtmlLocator.label('Archive'), '/p/home/backups/a.tar.gz')
        .click(button('Preview restore'))
        .resolve(PreviewRestore, BackupMessage.Previewed({ plan: plan({ archive: '/p/home/backups/a.tar.gz' }) }))
        .click(button('Restore'))
        .expect(Locator.attr('data-confirm', 'restore'))
        .toExist()
        .click(Locator.attr('data-action', 'cancel'))
        .expect(Locator.attr('data-confirm', 'restore'))
        .toBeAbsent()
        // Typing another archive drops the plan it no longer describes.
        .type(HtmlLocator.label('Archive'), '/p/home/backups/b.tar.gz')
        .expect(Locator.attr('data-restore-plan', ''))
        .toBeAbsent()
    }),
  )

  it.effect('scene: Preview stays disabled until an archive is named', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BackupNoDeps, {})
      s.expect(button('Preview restore'))
        .toBeDisabled()
        .type(HtmlLocator.label('Archive'), '/p/home/backups/a.tar.gz')
        .expect(button('Preview restore'))
        .toBeDisabled(false)
    }),
  )

  it.effect('story: a refused restore keeps the plan it showed and says why', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(BackupNoDeps, {})
      s.send(BackupMessage.Previewed({ plan: plan() }))
      s.send(BackupMessage.ClickedRestore({ archive: plan().archive }))
      s.send(BackupMessage.Confirmed())
      s.resolve(Restore, BackupMessage.Failed({ message: 'ArchiveInvalid: not a readable maocode backup — pass the .tar.gz installation.backup wrote' }))
      assert.strictEqual(s.model.plan?.verified, true)
      assert.strictEqual(s.model.error, 'ArchiveInvalid: not a readable maocode backup — pass the .tar.gz installation.backup wrote')
      assert.isFalse(s.model.busy)
    }),
  )
})
