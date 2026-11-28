/**
 * The ahead-of-time build step, as a pure function: schemas in, JavaScript source plus what producing it cost out.
 *
 * `run.ts` writes the source to `.generated/decoders.js` (through Effect's `FileSystem`, since no `node:*` import belongs
 * in a bench) and the `aot` worker imports that module and calls its `install(asts)`. Nothing here touches a decoder
 * registry: generation does not install, and does not execute a check or a transformation.
 */
import { SchemaAOTCompiler } from 'effect/schema'
import { workloads } from './fixtures.ts'
import { targetsOf } from './targets.ts'

export interface Compilation {
  readonly source: string
  readonly milliseconds: number
  readonly bytes: number
  readonly lines: number
  readonly targets: number
  /** Targets the compiler refused outright: no source, so that schema keeps the interpreter. */
  readonly refused: ReadonlyArray<string>
}

export const compile = (): Compilation => {
  const all = workloads()
  const targets = targetsOf(all)
  const started = performance.now()
  const source = SchemaAOTCompiler.compile(targets)
  const milliseconds = performance.now() - started
  // A target that generates nothing leaves the generated module without a `setCompiler` call for it.
  const refused = all
    .filter((_, index) => !SchemaAOTCompiler.compile([targets[index]!]).includes('setCompiler('))
    .map(workload => workload.name)
  return {
    source,
    milliseconds: Math.round(milliseconds * 1000) / 1000,
    bytes: new TextEncoder().encode(source).length,
    lines: source.split('\n').length,
    targets: targets.length,
    refused,
  }
}
