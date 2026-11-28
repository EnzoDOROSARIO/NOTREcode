/**
 * The compilation targets, in one order shared by the generator and the installer.
 *
 * `SchemaAOTCompiler.compile` emits a module whose `install(asts)` trusts that the array it receives has the same length
 * and order as the targets compiled, and that each AST has the same definition and sharing as at build time. Keeping the
 * order in one function is what makes that guarantee hold: the generator and the `aot` worker both call it.
 *
 * Encoding is not a separate schema: `Schema.encodeSync(codec)` decodes through `SchemaAST.flip(codec.ast)`, so an
 * encode workload targets the flipped AST with `decode`.
 */
import { SchemaAST } from 'effect'
import type { Target } from 'effect/schema/SchemaAOTCompiler'
import type { Workload } from './fixtures.ts'

const targetOf = (workload: Workload): Target =>
  workload.kind === 'encode'
    ? { ast: SchemaAST.flip(workload.codec.ast), operations: ['decode'] }
    : { ast: workload.codec.ast, operations: [workload.kind === 'is' ? 'is' : 'decode'] }

export const targetsOf = (workloads: ReadonlyArray<Workload>): ReadonlyArray<Target> => workloads.map(targetOf)
