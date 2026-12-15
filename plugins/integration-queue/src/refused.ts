import { Array, Effect, FileSystem, Option, Path } from 'effect'

/**
 * A refused line's note (F7, 2026-12-14): about 15 lines sat refused for hours because `landed.log`'s `rc=0` read as
 * "landed" and no verdict file existed. A refusal now leaves `landq/refused/<branch>.txt` — the verdict line, the gate's
 * log directory and the repro `gates.jsonl` recorded — and enqueuing the branch again or pushing it removes the file, so
 * `landq.sh refused` answers "is this line stuck?" without reading the ledger.
 */

export interface RefusedNoteInput {
  readonly branch: string
  readonly at: string
  readonly verdict: string
  readonly gateDir: Option.Option<string>
  readonly repro: Option.Option<{ readonly sha: string; readonly run: string }>
}

/** The note's text rules. */
export class RefusedNote {
  /** The file a branch's note lives in, `<directory>/refused/<branch>.txt`. */
  static file(input: { readonly path: Path.Path; readonly directory: string; readonly branch: string }) {
    return input.path.join(input.directory, 'refused', `${input.branch}.txt`)
  }

  /** What a person reads: the branch, when, the verdict, where the gate's own log is, and how to reproduce it. */
  static render(input: RefusedNoteInput) {
    const gate = Option.match(input.gateDir, { onNone: () => 'none (no gate ran)', onSome: dir => dir })
    const repro = Option.match(input.repro, {
      onNone: () => 'none (no gate record names it)',
      onSome: record => `${record.sha.slice(0, 12)} ${record.run}`,
    })

    return [
      `${input.branch} refused ${input.at}`,
      `verdict: ${input.verdict}`,
      `gate log: ${gate}`,
      `repro: ${repro}`,
      'cleared by: `landq.sh enqueue <branch>` again, or the branch being pushed',
      '',
    ].join('\n')
  }

  /** The newest `<state>/gate-logs/<ts>-<branch>` directory for the branch, from the directory names themselves. */
  static gateDir(input: { readonly state: string; readonly branch: string; readonly names: ReadonlyArray<string> }) {
    const suffix = `-${input.branch}`
    const found = Array.findLast([...input.names].sort(), name => name.endsWith(suffix))

    return Option.map(found, name => `${input.state}/gate-logs/${name}`)
  }

  /** The last `gates.jsonl` record whose `lines` name the branch, as its repro (the command and the commit it runs on). */
  static repro(records: string, branch: string) {
    const found = Array.findLast(records.split('\n'), line => {
      if (!/"repro":\s*\{/u.test(line)) return false
      const lines = /"lines":\[[^\]]*\]/u.exec(line)?.[0] ?? ''

      return lines.includes(`"${branch}"`)
    })
    if (Option.isNone(found)) return Option.none<{ readonly sha: string; readonly run: string }>()
    const sha = /"repro":\s*\{"sha":"([0-9a-f]+)"/u.exec(found.value)?.[1] ?? ''
    const run = /"repro":\s*\{"sha":"[0-9a-f]+","run":"((?:[^"\\]|\\.)*)"/u.exec(found.value)?.[1]

    return run === undefined
      ? Option.none<{ readonly sha: string; readonly run: string }>()
      : Option.some({ sha, run: run.replaceAll('\\"', '"').replaceAll('\\\\', '\\') })
  }
}

/** The notes directory: one file per branch whose latest verdict is a refusal. */
export const makeRefusedNotes = Effect.fnUntraced(function* (input: { readonly directory: string; readonly state: string }) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = path.join(input.directory, 'refused')

  const read = (file: string) => fs.readFileString(file).pipe(Effect.orElseSucceed(() => ''))

  /** Writes the branch's note: the verdict, the gate's log directory and the repro the gate record holds. */
  const write = (note: { readonly branch: string; readonly verdict: string; readonly at: string }) =>
    Effect.gen(function* () {
      const names = yield* fs.readDirectory(path.join(input.state, 'gate-logs')).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
      const records = yield* read(path.join(input.directory, 'gates.jsonl'))
      yield* fs.makeDirectory(directory, { recursive: true }).pipe(Effect.ignore)
      yield* fs.writeFileString(
        RefusedNote.file({ path, directory: input.directory, branch: note.branch }),
        RefusedNote.render({
          ...note,
          gateDir: RefusedNote.gateDir({ state: input.state, branch: note.branch, names }),
          repro: RefusedNote.repro(records, note.branch),
        }),
      )
    }).pipe(Effect.ignore)

  const clear = (branch: string) => fs.remove(RefusedNote.file({ path, directory: input.directory, branch })).pipe(Effect.ignore)

  /** The branches with a note, sorted. */
  const list = Effect.map(fs.readDirectory(directory).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => [])), names =>
    Array.filter(names, name => name.endsWith('.txt'))
      .map(name => name.slice(0, -'.txt'.length))
      .sort(),
  )

  const of = (branch: string) =>
    Effect.map(read(RefusedNote.file({ path, directory: input.directory, branch })), text => (text === '' ? Option.none<string>() : Option.some(text)))

  return { write, clear, list, of }
})
