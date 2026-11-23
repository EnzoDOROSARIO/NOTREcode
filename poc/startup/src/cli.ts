#!/usr/bin/env node
import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import * as NodePath from '@effect/platform-node/NodePath'
import { Layer } from 'effect'
import { main } from './main.ts'
import { nodeSqlite } from './sqlite-node.ts'

// ESM evaluates every static import before this line, so this mark is the module-load cost.
const importedAt = performance.now()

await main({ platform: Layer.merge(NodeFileSystem.layer, NodePath.layer), sqlite: nodeSqlite, importedAt })
