#!/usr/bin/env bun
import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import * as NodePath from '@effect/platform-node/NodePath'
import { Effect, Layer } from 'effect'
import { main } from './main.ts'

// ESM evaluates every static import before this line, so this mark is the module-load cost.
const importedAt = performance.now()

// bun's node:sqlite refuses the `allowExtension` option that @effect/sql-sqlite-node always passes, so bun gets the bun:sqlite driver.
// Bun implements node:fs and node:path, so the Node file system and path layers serve it too.
await main({
  platform: Layer.merge(NodeFileSystem.layer, NodePath.layer),
  sqlite: filename =>
    Layer.unwrap(
      Effect.map(
        Effect.promise(() => import('@effect/sql-sqlite-bun/SqliteClient')),
        driver => driver.layer({ filename, disableWAL: true }),
      ),
    ),
  importedAt,
})
