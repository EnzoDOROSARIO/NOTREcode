import { type Invocation, type KernelShape, withInvocation } from '@maocode/kernel'
import { temporaryDatabase } from '@maocode/kernel-test/database'
import { human } from '@maocode/kernel-test/invocation'
import { Effect } from 'effect'
import { type NoteScope, memoryNote } from '../src/contracts.ts'

/** A fresh SQLite file per test. */
export const database = temporaryDatabase('memory.db')

export const alice = (project: string, thread?: string): Invocation =>
  human('alice', { scope: thread === undefined ? { project } : { project, thread }, correlationId: `corr-${project}` })

export interface NewNote {
  readonly scope: NoteScope
  readonly kind: 'user' | 'feedback' | 'project' | 'reference'
  readonly text: string
  readonly tags?: ReadonlyArray<string>
}

export const addNote = (kernel: KernelShape, input: NewNote, as: Invocation = alice('maocode')) => kernel.invoke(memoryNote, input).pipe(withInvocation(as))
