import * as NodeServices from '@effect/platform-node/NodeServices'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Effect, FileSystem, Path } from 'effect'
import { instructionsList, instructionsResolve, type ResolveInput } from '../src/contracts.ts'
import { type InstructionsOptions, instructionsPlugin } from '../src/plugin.ts'

export const platform = NodeServices.layer

/** Writes `files` (relative path → content) under a fresh temp directory that lives as long as the test's scope. */
export const tree = (files: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-instructions-' }))
    yield* write(root, files)

    return root
  })

export const write = (root: string, files: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    for (const [relative, content] of Object.entries(files)) {
      const file = path.join(root, relative)
      yield* fs.makeDirectory(path.dirname(file), { recursive: true })
      yield* fs.writeFileString(file, content)
    }
  })

/** A kernel with only the instructions plugin; `home` defaults to a directory with no global instructions. */
export const instructions = (options: InstructionsOptions = {}) =>
  Effect.gen(function* () {
    const kernel = yield* makeKernel([instructionsPlugin({ home: '/nonexistent-home', ...options })])

    return {
      kernel,
      resolve: (input: ResolveInput) => kernel.invoke(instructionsResolve, input),
      list: (input: ResolveInput) => kernel.invoke(instructionsList, input),
    }
  })
