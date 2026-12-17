// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import { diskUsage, type DiskUsage } from '../src/contracts.ts'
import { AskReclaim, DiskMessage, DiskNoDeps, diskUrl, ForgetGone, LoadUsage } from '../src/ui/panel.ts'

/**
 * The Storage panel on Effect UI: two instances keep their own sort and their own expanded row (writing plugins rule 7),
 * and both post their state to their own URL field.
 */

const gib = 1024 ** 3

const thread = (id: string, title: string, unique: number, total: number) => ({
  thread: id,
  title,
  rootId: `workspace:${id}`,
  path: `/workspaces/${id}`,
  state: 'stale' as const,
  blocked: null,
  sizeBytes: total,
  allocatedBytes: total,
  uniqueBytes: unique,
  sharedBytes: total - unique,
  roles: { checkout: total / 4, dependencies: total / 2, scratch: total / 8, artifacts: total / 8 },
  lastWriteAt: 1_700_000_000_000,
})

const usageFixture = (): DiskUsage =>
  Schema.decodeUnknownSync(diskUsage.output)({
    volume: { path: '/volume', totalBytes: 460 * gib, availableBytes: 40 * gib, floorBytes: 23 * gib },
    threads: [
      thread('t1', 'Fix the disk', 1 * gib, 8 * gib),
      thread('t2', 'Ship the panel', 4 * gib, 4 * gib),
      thread('t3', 'Land the batch', 16 * gib, 16 * gib),
    ],
    stores: [
      {
        id: 'cache:pnpm-store',
        label: 'pnpm store',
        path: '/store',
        kind: 'package-store',
        sizeBytes: 22 * gib,
        reclaimableBytes: null,
        owner: 'pnpm store prune',
        hint: 'Removes packages no project uses.',
      },
    ],
    unattributed: [],
    gone: [],
    scan: {
      state: 'done',
      mode: 'cached',
      at: 1_700_000_000_000,
      startedAt: null,
      elapsedMs: 1_200,
      files: 100,
      dirs: 10,
      roots: [],
      errors: [],
      truncated: false,
      accuracy: 'estimated',
      uncertainty: 'this volume can share bytes between copies',
    },
    ledger: [],
    roots: [],
  })

/** A panel opened on the URL defaults, then answered with one snapshot. */
const fresh = () =>
  Effect.map(HtmlScene.make(DiskNoDeps, {}), scene => {
    scene.resolve(diskUrl.reading, diskUrl.defaults).resolve(LoadUsage, DiskMessage.Loaded({ usage: usageFixture(), focus: '' }))
    return scene
  })

describe('Storage on Effect UI', () => {
  it.effect('scene: ranks threads by reclaimable bytes, with the four facts one click away', () =>
    Effect.gen(function* () {
      const scene = yield* fresh()
      scene.expect(Locator.attr('data-disk-thread')).toHaveCount(3).expect(Locator.attr('data-disk-reclaimable')).toHaveCount(3)
      scene.expect(Locator.attr('data-disk-sort', 'reclaimable')).toHaveAttribute('aria-pressed', 'true')
      scene.expect(Locator.attr('data-disk-action', 'expand')).toHaveCount(3)
      scene.click(Locator.inside(Locator.attr('data-disk-thread', 't1'), HtmlLocator.role('button', { name: 'Breakdown' }))).resolve(diskUrl.writing, undefined)
      scene.expect(Locator.attr('data-disk-thread')).toHaveCount(3)
      scene.expect(Locator.inside(Locator.attr('data-disk-thread', 't1'), Locator.text('dependencies'))).toHaveCount(1)
    }),
  )

  it.effect('two panels keep their own sort and expanded row: changing one leaves the other alone', () =>
    Effect.gen(function* () {
      const first = yield* fresh()
      const second = yield* fresh()

      first.click(Locator.attr('data-disk-sort', 'size')).resolve(diskUrl.writing, undefined)
      first.expect(Locator.attr('data-disk-sort', 'size')).toHaveAttribute('aria-pressed', 'true')
      second.expect(Locator.attr('data-disk-sort', 'size')).toHaveAttribute('aria-pressed', 'false')
      second.expect(Locator.attr('data-disk-sort', 'reclaimable')).toHaveAttribute('aria-pressed', 'true')

      first.click(Locator.inside(Locator.attr('data-disk-thread', 't1'), HtmlLocator.role('button', { name: 'Breakdown' }))).resolve(diskUrl.writing, undefined)
      first.expect(Locator.inside(Locator.attr('data-disk-thread', 't1'), Locator.text('dependencies'))).toHaveCount(1)
      second.expect(Locator.text('dependencies')).toHaveCount(0)
      second.expect(Locator.attr('data-disk-action', 'expand')).toHaveCount(3)
    }),
  )

  it.effect('scene: an empty installation says where a root comes from, and an error names its failure', () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(DiskNoDeps, {})
      scene
        .resolve(diskUrl.reading, diskUrl.defaults)
        .resolve(LoadUsage, DiskMessage.Loaded({ usage: { ...usageFixture(), threads: [], stores: [], roots: [] }, focus: '' }))
      scene.expect(Locator.attr('data-disk-empty')).toHaveCount(1)
      const failed = yield* HtmlScene.make(DiskNoDeps, {})
      failed.resolve(diskUrl.reading, diskUrl.defaults).resolve(LoadUsage, DiskMessage.Failed({ message: 'the free space of this machine could not be read' }))
      failed.expect(Locator.attr('data-disk-error')).toHaveCount(1)
    }),
  )

  it.effect('scene: the summary leads with free space, what the disk holds and what reclaiming frees', () =>
    Effect.gen(function* () {
      const scene = yield* fresh()
      scene.expect(Locator.inside(Locator.attr('data-disk-summary'), Locator.text('40.0 GB free'))).toHaveCount(1)
      scene.expect(Locator.attr('data-disk-legend')).toHaveCount(4)
      for (const key of ['threads', 'stores', 'other', 'free'])
        scene.expect(Locator.attr('data-disk-swatch', key)).toHaveAttribute('class', /^\S+(?:\s+\S+){4,}$/u)
      scene.expect(Locator.attr('data-disk-reclaimable-total')).toHaveCount(1)
      scene.expect(Locator.text('21.0 GB reclaimable')).toHaveCount(1)
      scene.expect(Locator.attr('data-disk-cleanups')).toHaveCount(0)
    }),
  )

  it.effect('scene: stale records fold into one row that forgets them all after a confirm', () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(DiskNoDeps, {})
      const gone = [
        { thread: 'g1', title: 'Old spike', path: '/workspaces/g1' },
        { thread: 'g2', title: 'Older spike', path: '/workspaces/g2' },
      ]
      scene.resolve(diskUrl.reading, diskUrl.defaults).resolve(LoadUsage, DiskMessage.Loaded({ usage: { ...usageFixture(), gone }, focus: '' }))
      scene.expect(Locator.attr('data-disk-cleanup', 'gone')).toHaveCount(1)
      scene.expect(Locator.inside(Locator.attr('data-disk-cleanup', 'gone'), Locator.text('2 stale records'))).toHaveCount(1)
      scene.click(Locator.attr('data-disk-action', 'forget')).resolve(AskReclaim, DiskMessage.ConfirmedForget())
      scene.resolve(ForgetGone, DiskMessage.Forgot({ forgotten: 2, refused: [] }))
      scene.resolve(LoadUsage, DiskMessage.Loaded({ usage: usageFixture(), focus: '' }))
      scene.expect(Locator.attr('data-disk-cleanup', 'gone')).toHaveCount(0)
      scene.expect(Locator.attr('data-disk-notice')).toHaveCount(1)
      scene.expect(Locator.text('Forgot 2 stale records.')).toHaveCount(1)
    }),
  )

  it.effect('scene: a thread kept from reclaim says why in its meta line, with no second note beside its actions', () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(DiskNoDeps, {})
      const busy = { ...thread('t9', 'Still writing', 2 * gib, 2 * gib), state: 'idle' as const, blocked: 'written 2 min ago' }
      scene.resolve(diskUrl.reading, diskUrl.defaults).resolve(LoadUsage, DiskMessage.Loaded({ usage: { ...usageFixture(), threads: [busy] }, focus: '' }))
      scene.expect(Locator.attr('data-disk-thread', 't9')).toHaveCount(1)
      scene.expect(Locator.text('settles 10 min after its last write')).toBeAbsent()
    }),
  )

  it.effect('scene: a long run of stale records names the first few and counts the rest', () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(DiskNoDeps, {})
      const gone = ['1', '2', '3', '4', '5'].map(n => ({ thread: `g${n}`, title: `Spike ${n}`, path: `/workspaces/g${n}` }))
      scene.resolve(diskUrl.reading, diskUrl.defaults).resolve(LoadUsage, DiskMessage.Loaded({ usage: { ...usageFixture(), gone }, focus: '' }))
      scene.expect(Locator.text('Spike 1 · Spike 2 · Spike 3 and 2 more')).toHaveCount(1)
    }),
  )

  it.effect('scene: empty workspaces and unread folders stay folded until asked for', () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(DiskNoDeps, {})
      const usage = usageFixture()
      const withEmpty = {
        ...usage,
        threads: [...usage.threads, thread('t4', 'Never ran', 0, 0), thread('t5', 'Never ran either', 0, 0)],
        scan: { ...usage.scan, errors: [{ path: '/workspaces/locked', reason: 'permission denied' }] },
      }
      scene.resolve(diskUrl.reading, diskUrl.defaults).resolve(LoadUsage, DiskMessage.Loaded({ usage: withEmpty, focus: '' }))
      scene.expect(Locator.attr('data-disk-thread')).toHaveCount(3)
      scene.expect(Locator.text('2 empty workspaces not shown')).toHaveCount(1)
      scene.click(Locator.attr('data-disk-action', 'empty'))
      scene.expect(Locator.attr('data-disk-thread')).toHaveCount(5)
      scene.expect(Locator.text('permission denied', { exact: false })).toHaveCount(0)
      scene.click(Locator.attr('data-disk-action', 'errors'))
      scene.expect(Locator.text('permission denied', { exact: false })).toHaveCount(1)
    }),
  )
})
