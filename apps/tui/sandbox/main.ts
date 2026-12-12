#!/usr/bin/env node
import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import * as NodePath from '@effect/platform-node/NodePath'
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeStdio from '@effect/platform-node/NodeStdio'
import * as NodeTerminal from '@effect/platform-node/NodeTerminal'
import { Host } from '@notrecode/host'
import { Effect, Layer, Path } from 'effect'
import * as Terminal from 'effect/Terminal'
import { processInput } from '../src/input/stdin.ts'
import { detectColorDepth } from '../src/render/style.ts'
import { runSandbox } from './viewer.ts'

/**
 * `node --run sandbox:tui` (`plans/sandbox.md` §4.6, §5C): the repository-only terminal scene browser. It is deliberately
 * not a `notre tui` flag and not part of `apps/tui/src`: the demo graph costs the shipped CLI nothing, and a scene viewer
 * that only a checkout can run never ships a fixture in a release.
 *
 * The terminal is the process's, entered and left by the TUI itself; Esc closes a preview instead of ending input, so the
 * picker gets the keys back. Raw stdin is the same stream `notre tui` reads, so the open screen sees its normal keys.
 */

// Esc, Ctrl+C and Ctrl+D are the TUI's keys to handle: the terminal's input never ends on one of them.
const terminalLayer = Layer.effect(
  Terminal.Terminal,
  NodeTerminal.make(() => false),
)

const program = Effect.gen(function* () {
  const host = yield* Host
  const path = yield* Path.Path
  const terminal = yield* Terminal.Terminal
  yield* runSandbox({
    root: path.resolve(import.meta.dirname, '../../..'),
    terminal,
    input: processInput,
    color: detectColorDepth(yield* host.env),
  })
})

NodeRuntime.runMain(program.pipe(Effect.provide(Layer.mergeAll(terminalLayer, NodeStdio.layer, NodeFileSystem.layer, NodePath.layer))))
