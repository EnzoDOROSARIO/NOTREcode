import * as NodeServices from '@effect/platform-node/NodeServices'
import { type Invocation, type KernelShape, withInvocation } from '@maocode/kernel'
import { node } from '@maocode/storage-sqlite/node'
import { Effect, FileSystem, Layer, Path } from 'effect'
import { type NoteScope, memoryNote } from '../src/contracts.ts'

const temporaryFile = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  return path.join(yield* fs.makeTempDirectoryScoped(), 'memory.db')
}).pipe(Effect.provide(NodeServices.layer))

/** A fresh SQLite file per test. */
export const database = Layer.unwrap(Effect.map(temporaryFile, filename => node({ filename })))

export const alice = (project: string, thread?: string): Invocation => ({
  participant: { id: 'alice', kind: 'human' },
  scope: thread === undefined ? { project } : { project, thread },
  correlationId: `corr-${project}`,
})

export interface NewNote {
  readonly scope: NoteScope
  readonly kind: 'user' | 'feedback' | 'project' | 'reference'
  readonly text: string
  readonly tags?: ReadonlyArray<string>
}

export const addNote = (kernel: KernelShape, input: NewNote, as: Invocation = alice('maocode')) => kernel.invoke(memoryNote, input).pipe(withInvocation(as))
