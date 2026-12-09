// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import { diskUsage, type DiskUsage } from '../src/contracts.ts'
import { DiskMessage, DiskNoDeps, diskUrl, LoadUsage } from '../src/ui/panel.ts'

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
    threads: [thread('t1', 'Fix the disk', 1 * gib, 8 * gib), thread('t2', 'Ship the panel', 4 * gib, 4 * gib), thread('t3', 'Land the batch', 16 * gib, 16 * gib)],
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
      scene
        .expect(Locator.attr('data-disk-thread'))
        .toHaveCount(3)
        .expect(Locator.attr('data-disk-reclaimable'))
        .toHaveCount(3)
      scene.expect(Locator.attr('data-disk-sort', 'reclaimable')).toHaveAttribute('aria-pressed', 'true')
      scene.expect(Locator.attr('data-disk-action', 'expand')).toHaveCount(3)
      scene
        .click(Locator.inside(Locator.attr('data-disk-thread', 't1'), HtmlLocator.role('button', { name: 'Breakdown' })))
        .resolve(diskUrl.writing, undefined)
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

      first
        .click(Locator.inside(Locator.attr('data-disk-thread', 't1'), HtmlLocator.role('button', { name: 'Breakdown' })))
        .resolve(diskUrl.writing, undefined)
      first.expect(Locator.inside(Locator.attr('data-disk-thread', 't1'), Locator.text('dependencies'))).toHaveCount(1)
      second.expect(Locator.text('dependencies')).toHaveCount(0)
      second.expect(Locator.attr('data-disk-action', 'expand')).toHaveCount(3)
    }),
  )

  it.effect('scene: an empty installation says where a root comes from, and an error names its failure', () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(DiskNoDeps, {})
      scene.resolve(diskUrl.reading, diskUrl.defaults).resolve(LoadUsage, DiskMessage.Loaded({ usage: { ...usageFixture(), threads: [], stores: [], roots: [] }, focus: '' }))
      scene.expect(Locator.attr('data-disk-empty')).toHaveCount(1)
      const failed = yield* HtmlScene.make(DiskNoDeps, {})
      failed.resolve(diskUrl.reading, diskUrl.defaults).resolve(LoadUsage, DiskMessage.Failed({ message: 'the free space of this machine could not be read' }))
      failed.expect(Locator.attr('data-disk-error')).toHaveCount(1)
    }),
  )
})
