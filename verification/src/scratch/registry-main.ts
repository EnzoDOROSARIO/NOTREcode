#!/usr/bin/env node
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect } from 'effect'
import { Registry } from './registry.ts'

/** Print the operation ids as JSON, from a process of its own so a gate can record what it reads (`Registry.operationsCached`). */
Registry.operations().pipe(
  Effect.flatMap(operations => Console.log(JSON.stringify(operations))),
  Effect.tapError(error => Console.error(`${error.message}\n${'hint' in error ? error.hint : ''}`)),
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain({ disableErrorReporting: true }),
)
