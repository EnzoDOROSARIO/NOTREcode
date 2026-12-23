import { Option, Schema } from 'effect'

/** What Node and Bun throw for an `import()` of a package nobody installed beside the build. */
const ModuleNotFound = Schema.Struct({ code: Schema.Literal('ERR_MODULE_NOT_FOUND'), message: Schema.String })
const decodeModuleNotFound = Schema.decodeUnknownOption(ModuleNotFound)

/**
 * The `@notrecode` package a module-not-found error names, or none (tooling/composition/README.md, the CLI core split): a plugin this build
 * does not ship is reported as not installed, while any other load failure stays what it was.
 */
export const missingPackageOf = (error: unknown): Option.Option<string> =>
  decodeModuleNotFound(error).pipe(Option.flatMap(found => Option.fromNullishOr(/@notrecode\/[a-z0-9-]+/u.exec(found.message)?.[0])))

/**
 * `import()` of a module an entry can live without: `undefined` when its package is not installed beside this build, so a
 * core-only build keeps the entry with that part missing; any other failure still rejects.
 */
export const importIfInstalled = async <A>(load: () => Promise<A>): Promise<A | undefined> => {
  try {
    return await load()
  } catch (error) {
    if (Option.isSome(missingPackageOf(error))) return undefined
    throw error
  }
}
