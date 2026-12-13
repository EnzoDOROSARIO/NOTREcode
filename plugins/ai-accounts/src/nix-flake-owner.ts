import { Effect, FileSystem, Option, Path, PlatformError, Schema } from 'effect'
import type { NixFlakeOwner } from './harness.ts'

/** The part of `flake.lock` that names the flake's own inputs: the root node's `inputs` keys. */
const FlakeLock = Schema.Struct({
  root: Schema.String,
  nodes: Schema.Record(Schema.String, Schema.Struct({ inputs: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)) })),
})
const decodeFlakeLock = Schema.decodeUnknownOption(Schema.fromJsonString(FlakeLock))

/** A configuration repository is small; a walk past these bounds is reading something that is not one. */
const maxFiles = 2_000
const maxDepth = 8

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')

/** `<input>.packages.<system>.<pname>` (or `."<pname>"`), the way a module installs one input's package. */
const inputReference = (input: string, pname: string) =>
  new RegExp(`(?:^|[^\\w-])${escape(input)}\\.packages\\.[^\\s;]*?\\.(?:${escape(pname)}|"${escape(pname)}")(?![\\w-])`, 'u')

/** `pkgs.<pname>`: a package taken from the flake's nixpkgs input. */
const nixpkgsReference = (pname: string) => new RegExp(`(?:^|[^\\w-])pkgs\\.(?:${escape(pname)}|"${escape(pname)}")(?![\\w-])`, 'u')

const versionPin = /\bversion\s*=\s*"([^"]+)"/u

/**
 * Which part of a Nix flake installs one store package, read from its files only: a `packages/<pname>/default.nix`
 * pin, an input whose packages a module references, or nixpkgs. Nothing is evaluated or built, and nothing is written:
 * the answer is the edit and the lock update a person (or the fleet change through that flake) makes. A package the
 * files do not name stays `unproven`, never a guessed input.
 */
export const makeNixFlakeOwner = (deps: { readonly fs: FileSystem.FileSystem; readonly path: Path.Path }) => {
  const readText = (file: string) => deps.fs.readFileString(file).pipe(Effect.option)

  const isDirectory = (entry: string) =>
    deps.fs.stat(entry).pipe(
      Effect.map(info => info.type === 'Directory'),
      Effect.catchIf(PlatformError.isPlatformError, () => Effect.succeed(false)),
    )

  /** The flake's `.nix` files, skipping dot directories (`.git`, `.jj`), `node_modules` and `result` links. */
  const nixFiles = Effect.fnUntraced(function* (root: string) {
    const found: Array<string> = []
    const walk = (directory: string, depth: number): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (depth > maxDepth || found.length >= maxFiles) return
        const entries = yield* deps.fs.readDirectory(directory).pipe(Effect.orElseSucceed(() => []))
        for (const name of [...entries].sort()) {
          if (found.length >= maxFiles) return
          if (name.startsWith('.') || name === 'node_modules' || name.startsWith('result')) continue
          const entry = deps.path.join(directory, name)
          if (name.endsWith('.nix')) found.push(entry)
          else if (yield* isDirectory(entry)) yield* walk(entry, depth + 1)
        }
      })
    yield* walk(root, 0)

    return found
  })

  return Effect.fn('harness nix owner read')(function* (input: { readonly flake: string; readonly pname: string }) {
    const flake = input.flake
    const pin = deps.path.join(flake, 'packages', input.pname, 'default.nix')
    const pinned = yield* readText(pin)
    if (Option.isSome(pinned)) return { kind: 'pin', flake, file: pin, version: versionPin.exec(pinned.value)?.[1] ?? null } satisfies NixFlakeOwner
    const lock = Option.flatMap(yield* readText(deps.path.join(flake, 'flake.lock')), decodeFlakeLock)
    const inputs = Option.match(lock, {
      onNone: (): ReadonlyArray<string> => [],
      onSome: decoded => Object.keys(decoded.nodes[decoded.root]?.inputs ?? {}),
    })
    const files = yield* nixFiles(flake)
    const texts = yield* Effect.forEach(files, file => readText(file).pipe(Effect.map(text => ({ file, text: Option.getOrElse(text, () => '') }))), {
      concurrency: 4,
    })

    // An input that ships the package itself wins over nixpkgs: that input is what a lock update has to move.
    for (const name of inputs.filter(each => each !== 'nixpkgs')) {
      const reference = inputReference(name, input.pname)
      const hit = texts.find(each => reference.test(each.text))
      if (hit !== undefined) return { kind: 'input', flake, input: name, file: hit.file } satisfies NixFlakeOwner
    }
    if (inputs.includes('nixpkgs')) {
      const reference = nixpkgsReference(input.pname)
      const hit = texts.find(each => reference.test(each.text))
      if (hit !== undefined) return { kind: 'input', flake, input: 'nixpkgs', file: hit.file } satisfies NixFlakeOwner
    }
    return { kind: 'unproven', flake } satisfies NixFlakeOwner
  })
}
