// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator, Story } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import type { HealthEntry } from '@maocode/observability/health'
import type { DoctorFinding, DoctorReport } from '@maocode/runtime/doctor-contracts'
import { Effect } from 'effect'
import { Dismiss, HealthMessage, HealthNoDeps, LoadHealth, RunDoctor } from '../src/web/views/islands/health-component.ts'

/**
 * The Health section (`plans/ui-parity.md` §4.8): the background failures `health.list` folds by source and problem,
 * each with its recovery hint and a Dismiss (`health.dismiss`), plus "Run doctor" (`installation.doctor`) and what each
 * check found. A failure that would only be in a log reaches the person who can fix it.
 */

const entry = (key: string, over: Partial<HealthEntry> = {}): HealthEntry => ({
  key,
  source: 'usage.record',
  problem: 'the usage write failed',
  hint: 'Check that the SQLite database under MAOCODE_HOME is writable, then retry.',
  state: 'failing',
  count: 3,
  firstAt: 1_700_000_000_000,
  lastAt: 1_700_000_900_000,
  lastError: 'SqlError: database is locked',
  notifiedAt: null,
  ...over,
})

const finding = (check: string, status: DoctorFinding['status'], summary: string, hint: string | null = null): DoctorFinding => ({
  check,
  status,
  summary,
  hint,
})

const report = (worst: DoctorReport['worst'], findings: ReadonlyArray<DoctorFinding>): DoctorReport => ({ worst, findings: [...findings] })

const button = (name: string) => HtmlLocator.role('button', { name })

const inEntry = (key: string, locator: Locator.Locator) => Locator.inside(Locator.attr('data-health', key), locator)

const loaded = (entries: ReadonlyArray<HealthEntry>) => HealthMessage.Loaded({ entries: [...entries] })

describe('Health on Effect UI', () => {
  it.effect('scene: with no background failure it says so', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(HealthNoDeps, {})
      s.resolve(LoadHealth, loaded([])).expect(Locator.text('No background failure reported')).toExist()
    }),
  )

  it.effect('scene: a failed read shows why as an alert, and no empty state claims there is none', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(HealthNoDeps, {})
      s.resolve(LoadHealth, HealthMessage.Failed({ message: 'HealthStoreError: database is locked — check the SQLite file' }))
        .expect(HtmlLocator.role('alert'))
        .toHaveText('HealthStoreError: database is locked — check the SQLite file')
        .expect(Locator.text('No background failure reported'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: an entry names its source, its problem, its count and its hint, and Dismiss removes it', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(HealthNoDeps, {})
      s.resolve(LoadHealth, loaded([entry('usage.record|the usage write failed')]))
        .expect(inEntry('usage.record|the usage write failed', Locator.text('usage.record')))
        .toExist()
        .expect(inEntry('usage.record|the usage write failed', Locator.text('the usage write failed')))
        .toExist()
        .expect(inEntry('usage.record|the usage write failed', Locator.text('3 failure(s)')))
        .toExist()
        .expect(inEntry('usage.record|the usage write failed', Locator.text('Check that the SQLite database under MAOCODE_HOME is writable')))
        .toExist()
        .expect(inEntry('usage.record|the usage write failed', Locator.text('SqlError: database is locked')))
        .toExist()
        .click(inEntry('usage.record|the usage write failed', button('Dismiss')))
        .expectExact(Dismiss.make({ key: 'usage.record|the usage write failed' }))
        .resolve(Dismiss, HealthMessage.Dismissed({ key: 'usage.record|the usage write failed', removed: true }))
        .expect(Locator.text('Dismissed usage.record|the usage write failed.'))
        .toExist()
        .expectExact(LoadHealth)
        .resolve(LoadHealth, loaded([]))
    }),
  )

  it.effect('scene: a recovered entry says it recovered, and its count is what it was', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(HealthNoDeps, {})
      s.resolve(LoadHealth, loaded([entry('inbox.observer|the observer threw', { source: 'inbox.observer', state: 'recovered', count: 1 })]))
        .expect(inEntry('inbox.observer|the observer threw', Locator.text('recovered')))
        .toExist()
        .expect(inEntry('inbox.observer|the observer threw', Locator.text('1 failure(s)')))
        .toExist()
    }),
  )

  it.effect('scene: Run doctor lists each check with its status and hint', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(HealthNoDeps, {})
      s.resolve(LoadHealth, loaded([]))
        .click(button('Run doctor'))
        .expectExact(RunDoctor.make({}))
        .resolve(
          RunDoctor,
          HealthMessage.LoadedDoctor({
            report: report('warn', [
              finding('home', 'ok', 'the home directory is writable'),
              finding('database', 'warn', 'the database is 1 800 MB', 'Run `mao installation backup`, then prune settled runs.'),
              finding('trust', 'skipped', 'the project is not trusted'),
            ]),
          }),
        )
        .expect(Locator.attr('data-doctor-worst', 'warn'))
        .toHaveText('Worst finding: warn.')
        .expect(Locator.attr('data-doctor-check', 'database'))
        .toExist()
        .expect(Locator.text('the database is 1 800 MB'))
        .toExist()
        .expect(Locator.text('Run `mao installation backup`, then prune settled runs.'))
        .toExist()
        .expect(Locator.attr('data-doctor-status', 'skipped'))
        .toExist()
    }),
  )

  it.effect('scene: a healthy report says everything checked out', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(HealthNoDeps, {})
      s.resolve(LoadHealth, loaded([]))
        .click(button('Run doctor'))
        .resolve(RunDoctor, HealthMessage.LoadedDoctor({ report: report('ok', [finding('home', 'ok', 'the home directory is writable')]) }))
        .expect(Locator.attr('data-doctor-worst', 'ok'))
        .toHaveText('Everything checked out.')
    }),
  )

  it.effect('scene: a doctor that could not run shows why as an alert', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(HealthNoDeps, {})
      s.resolve(LoadHealth, loaded([]))
        .click(button('Run doctor'))
        .resolve(RunDoctor, HealthMessage.Failed({ message: 'OperationDenied: installation.doctor is not exposed by this server' }))
        .expect(HtmlLocator.role('alert'))
        .toHaveText('OperationDenied: installation.doctor is not exposed by this server')
    }),
  )

  it.effect('story: Dismiss is busy until the read comes back, then the entry is gone', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(HealthNoDeps, {})
      s.resolve(LoadHealth, loaded([entry('a|b')]))
      s.send(HealthMessage.ClickedDismiss({ key: 'a|b' }))
      assert.isTrue(s.model.busy)
      s.resolve(Dismiss, HealthMessage.Dismissed({ key: 'a|b', removed: true })).resolve(LoadHealth, loaded([]))
      assert.isFalse(s.model.busy)
      assert.strictEqual(s.model.entries.length, 0)
      assert.strictEqual(s.model.notice, 'Dismissed a|b.')
    }),
  )
})
