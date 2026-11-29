import { Effect, FileSystem, type Path, Schema } from 'effect'
import { WorkspaceIoFailure, WorkspaceRecipeInvalid } from './contracts.ts'

/** One named port in a recipe. Each workspace gets `base + slot`, so two workspaces of a project never clash. */
const Port = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65_535 }))

/**
 * What `.maocode/workspace.json` holds. `setup` runs in every new workspace, in order; `copy` lists globs of the
 * project's untracked files (local settings, certificates) that a fresh checkout would otherwise lack; `ports` are base
 * ports offset per workspace; `env` is extra environment for the setup commands and for processes started with this
 * recipe; `allowSecrets` is the explicit opt-in that lets a copy rule carry an env file or key material.
 */
const WorkspaceRecipe = Schema.Struct({
  setup: Schema.optionalKey(Schema.Array(Schema.Trimmed.check(Schema.isNonEmpty()))).annotate({
    description: 'Shell commands run in the new workspace, in order.',
  }),
  copy: Schema.optionalKey(Schema.Array(Schema.Trimmed.check(Schema.isNonEmpty()))).annotate({
    description: 'Globs of untracked project files to copy into the workspace, relative to the project root.',
  }),
  ports: Schema.optionalKey(Schema.Record(Schema.String.check(Schema.isPattern(/^[A-Za-z][A-Za-z0-9_]*$/u)), Port)).annotate({
    description: 'Base ports; the workspace slot is added to each and exported as `MAOCODE_PORT_<NAME>`.',
  }),
  env: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)).annotate({ description: 'Extra environment for setup commands and for processes.' }),
  allowSecrets: Schema.optionalKey(Schema.Boolean).annotate({
    description:
      'Also copy the `.env*` files and key material a `copy` rule matches. Off unless set to true: a carried secret is written to every new workspace.',
  }),
})
type WorkspaceRecipe = typeof WorkspaceRecipe.Type

/** The effective recipe: defaults filled in, `.worktreeinclude` patterns merged into `copy`. */
export interface RecipeDefinition {
  readonly setup: ReadonlyArray<string>
  readonly copy: ReadonlyArray<string>
  readonly ports: Readonly<Record<string, number>>
  readonly env: Readonly<Record<string, string>>
  /** `true` only when the project set it: absent means secrets a copy rule matches stay in the project. */
  readonly allowSecrets: boolean
}

interface LoadedRecipe {
  readonly definition: RecipeDefinition
  /** The recipe file that was read, or `undefined` when the project has none and defaults apply. */
  readonly source: string | undefined
}

const emptyRecipe: RecipeDefinition = { setup: [], copy: [], ports: {}, env: {}, allowSecrets: false }

const recipeFailure = (file: string | undefined, problem: string) =>
  new WorkspaceRecipeInvalid({
    file: file ?? null,
    problem,
    hint: 'Fix `.maocode/workspace.json`: it is a JSON object with optional `setup` (strings), `copy` (globs), `ports` (name → port), `env` (name → value) and `allowSecrets` (boolean). Remove it to use the defaults.',
  })

const readLines = (text: string): ReadonlyArray<string> =>
  text
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.length > 0 && !line.startsWith('#'))

/**
 * Reads the project's recipe. `.maocode/workspace.json` is the source; `.worktreeinclude` next to it (the file Claude
 * Code uses) adds copy patterns. A missing recipe means the defaults: nothing to run, nothing to copy, no ports.
 */
const loadRecipe = (options: {
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
  readonly project: string
}): Effect.Effect<LoadedRecipe, WorkspaceRecipeInvalid> =>
  Effect.gen(function* () {
    const { fs, path, project } = options
    const recipeFile = path.join(project, '.maocode', 'workspace.json')
    const includeFile = path.join(project, '.worktreeinclude')
    const decodeRecipe = Schema.decodeUnknownEffect(Schema.fromJsonString(WorkspaceRecipe))
    const parsed = yield* Effect.gen(function* () {
      if (!(yield* fs.exists(recipeFile).pipe(Effect.orElseSucceed(() => false)))) return { source: undefined, recipe: emptyRecipe }
      const text = yield* fs.readFileString(recipeFile).pipe(Effect.mapError(error => recipeFailure(recipeFile, error.message)))
      const decoded = yield* decodeRecipe(text, { onExcessProperty: 'error' }).pipe(Effect.mapError(error => recipeFailure(recipeFile, error.message)))
      return { source: recipeFile, recipe: decoded }
    })
    const includes = yield* Effect.gen(function* () {
      if (!(yield* fs.exists(includeFile).pipe(Effect.orElseSucceed(() => false)))) return []
      const text = yield* fs.readFileString(includeFile).pipe(Effect.orElseSucceed(() => ''))
      return readLines(text)
    })
    const recipe = parsed.recipe
    return {
      source: parsed.source,
      definition: {
        setup: recipe.setup ?? [],
        copy: [...new Set([...(recipe.copy ?? []), ...includes])],
        ports: recipe.ports ?? {},
        env: recipe.env ?? {},
        allowSecrets: recipe.allowSecrets ?? false,
      },
    }
  })

/** The lowest slot no other workspace of this project holds; a removed workspace frees its slot for reuse. */
const nextSlot = (used: ReadonlyArray<number>): number => {
  const taken = new Set(used)
  let slot = 0
  while (taken.has(slot)) slot += 1
  return slot
}

/** Named ports resolved for a slot: `app: 3000` in slot 2 is 3002. */
const resolvedPorts = (ports: Readonly<Record<string, number>>, slot: number): Readonly<Record<string, number>> =>
  Object.fromEntries(Object.entries(ports).map(([name, port]) => [name, port + slot]))

/** `app` and `api_server` become `MAOCODE_PORT_APP` / `MAOCODE_PORT_API_SERVER`, the same names `processes.start` exports. */
const portEnvironment = (ports: Readonly<Record<string, number>>): Readonly<Record<string, string>> =>
  Object.fromEntries(Object.entries(ports).map(([name, port]) => [`MAOCODE_PORT_${name.toUpperCase().replace(/[^A-Z0-9]+/gu, '_')}`, String(port)]))

/**
 * The environment the recipe exports to setup commands and to processes started in the workspace. `PORT` names the
 * first declared port, because most dev servers read it; the named variables stay available for the others.
 */
const recipeEnvironment = (options: {
  readonly definition: RecipeDefinition
  readonly slot: number
  readonly workspacePath: string
  readonly thread: string
}) => {
  const ports = resolvedPorts(options.definition.ports, options.slot)
  const environment = Object.assign({}, Object.fromEntries(Object.entries(options.definition.env)), portEnvironment(ports), {
    MAOCODE_WORKSPACE_SLOT: String(options.slot),
    MAOCODE_WORKSPACE_PATH: options.workspacePath,
    MAOCODE_WORKSPACE_THREAD: options.thread,
  })
  const [first] = Object.values(ports)
  if (first !== undefined) environment.PORT = String(first)
  return environment
}

/** Directories a copy glob never walks: they are large, generated, or the VCS metadata itself. */
const defaultCopyExcludes: ReadonlyArray<string> = ['node_modules', '**/node_modules', '.git', '**/.git', '.jj', '**/.jj', '.hg', '**/.hg', '.svn', '**/.svn']

/**
 * The suffixes of an `.env` file that hold key names instead of values, so a template is not a secret and a project can
 * keep shipping `copy: ['.env.example']` (or a `.worktreeinclude` naming it) unchanged.
 */
const envTemplates: ReadonlySet<string> = new Set(['example', 'sample', 'template', 'dist', 'defaults'])

/**
 * File names that are a credential, not a setting: a copy rule matching one needs the recipe's `allowSecrets`. Compared
 * lowercased, so `.ENV` and `.Aws/Credentials` are the same file as `.env` and `.aws/credentials`.
 */
const secretNames: ReadonlySet<string> = new Set([
  '.dev.vars',
  '.env',
  '.envrc',
  '.git-credentials',
  '.htpasswd',
  '.netrc',
  '.npmrc',
  '.pgpass',
  '.pypirc',
  'application_default_credentials.json',
  'credentials',
  'credentials.json',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
  'id_rsa',
  'kubeconfig',
])

/** Extensions of private keys and keystores, matched on the file name so a glob cannot widen around them. */
const secretExtensions: ReadonlyArray<string> = ['.jks', '.key', '.keystore', '.p12', '.pem', '.pfx', '.ppk']

/**
 * Whether a copy match holds a value a workspace should not get by default: an `.env` with values in it, a private key,
 * a credential store. Withheld rather than refused, because refusing would break every project whose
 * `.worktreeinclude` names `.env`; `allowSecrets: true` is the one way past it.
 */
const isSecretFile = (file: string): boolean => {
  const name = file.slice(file.lastIndexOf('/') + 1).toLowerCase()
  // A template holds key names rather than values, so `.env.example` and `.dev.vars.example` stay copyable. Checked
  // first, because every other `.env` and `.dev.vars` file below is withheld.
  const isTemplate = (prefix: string) => name.startsWith(prefix) && envTemplates.has(name.slice(prefix.length))
  if (isTemplate('.env.') || isTemplate('.dev.vars.')) return false
  if (secretNames.has(name)) return true
  // An `.env` that is not a template, whatever its case, and the same file named for a stage (`prod.env`).
  if (name.startsWith('.env') || name.endsWith('.env')) return true
  return secretExtensions.some(extension => name.endsWith(extension))
}

const maxCopiedFiles = 1_000

/** What a copy rule brings: the files a new workspace gets, and the matches withheld because they hold a secret. */
interface CopyMatches {
  readonly files: ReadonlyArray<string>
  readonly withheld: ReadonlyArray<string>
}

/**
 * The files a recipe would copy: matches of the `copy` globs that the project's VCS does not track. Copying only
 * untracked files is what keeps a workspace isolated: a modified tracked file stays a change of the project checkout,
 * while local settings still reach the workspace. A match that holds a secret is withheld unless the recipe allows it,
 * and listed as withheld so the preview can say what stayed behind. Sorted and capped, so one broad glob cannot copy a
 * whole disk.
 */
const matchCopy = (options: {
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
  readonly project: string
  readonly patterns: ReadonlyArray<string>
  readonly tracked: ReadonlySet<string>
  readonly allowSecrets: boolean
}): Effect.Effect<CopyMatches, WorkspaceIoFailure> =>
  Effect.gen(function* () {
    const { fs, path, project, patterns, tracked, allowSecrets } = options
    if (patterns.length === 0) return { files: [], withheld: [] } satisfies CopyMatches
    const matches = yield* Effect.forEach(
      patterns,
      pattern =>
        fs.glob(pattern, { root: project, dot: true, exclude: defaultCopyExcludes }).pipe(
          Effect.mapError(
            error =>
              new WorkspaceIoFailure({
                path: project,
                message: `could not match copy pattern ${pattern}: ${error.message}`,
                hint: 'Patterns are relative to the project root and use glob syntax (`**/*.pem`). Fix the recipe and retry.',
              }),
          ),
        ),
      { concurrency: 'unbounded' },
    )
    const unique = [...new Set(matches.flat())].sort()
    const eligible = yield* Effect.forEach(
      unique,
      relative =>
        Effect.map(fs.stat(path.join(project, relative)), info => (info.type === 'File' && !tracked.has(relative) ? relative : undefined)).pipe(
          Effect.orElseSucceed(() => undefined),
        ),
      { concurrency: 8 },
    )
    const found = eligible.filter(file => file !== undefined)
    if (allowSecrets) return { files: found.slice(0, maxCopiedFiles), withheld: [] } satisfies CopyMatches
    const secrets = found.filter(isSecretFile)
    return { files: found.filter(file => !isSecretFile(file)).slice(0, maxCopiedFiles), withheld: secrets } satisfies CopyMatches
  })

/** Copies matched files into the workspace, creating parents. Returns the relative paths written. */
const copyInto = (options: {
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
  readonly project: string
  readonly workspacePath: string
  readonly files: ReadonlyArray<string>
}): Effect.Effect<ReadonlyArray<string>, WorkspaceIoFailure> =>
  Effect.gen(function* () {
    const { fs, path, project, workspacePath, files } = options
    const failure = (file: string, message: string) =>
      new WorkspaceIoFailure({
        path: path.join(workspacePath, file),
        message,
        hint: 'Check that the workspace directory is writable and that the project still has the file; fix the recipe or the copy pattern and retry.',
      })
    yield* Effect.forEach(
      files,
      file =>
        Effect.gen(function* () {
          const target = path.join(workspacePath, file)
          const bytes = yield* fs.readFile(path.join(project, file)).pipe(Effect.mapError(error => failure(file, error.message)))
          yield* fs.makeDirectory(path.dirname(target), { recursive: true }).pipe(Effect.mapError(error => failure(file, error.message)))
          yield* fs.writeFile(target, bytes).pipe(Effect.mapError(error => failure(file, error.message)))
        }),
      { concurrency: 8, discard: true },
    )
    return files
  })

/**
 * Recipe provisioning, grouped so the package exports a capability instead of a bag of helpers. `create` and
 * `workspaces.recipe` share `load`/`nextSlot`/`matchCopy`, so a preview and the real run cannot disagree.
 */
export const WorkspaceRecipes = {
  load: loadRecipe,
  nextSlot,
  resolvedPorts,
  portEnvironment,
  environment: recipeEnvironment,
  matchCopy,
  copyInto,
}
