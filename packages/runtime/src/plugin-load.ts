import { Effect, Schema } from 'effect'

/**
 * A package this process imports on demand is not in the installation: the build lists it, `node_modules` no longer
 * has it. A typed failure, not a defect — a caller names the package and the one recovery path, and a boot disables the
 * feature that needed it instead of dying. A default boot imports no optional package, so this only happens to an
 * installation that no longer matches the running build.
 */
export class PluginPackageMissing extends Schema.TaggedError<PluginPackageMissing>()('PluginPackageMissing', {
  package: Schema.String,
  reason: Schema.String,
  hint: Schema.String,
}) {
  override get message() {
    return `the plugin package ${this.package} could not be loaded: ${this.reason}`
  }
}

/** The one recovery path for a package a build ships and the installation lost. */
export const packageMissingHint = 'Reinstall notrecode or run notre doctor'

/**
 * One on-demand import as a typed effect: a generated loader (`plugin-loaders.gen.ts`) or a dynamic `import()` of a
 * plugin subpath. Its rejection is the package being absent or broken, which a caller can act on.
 */
export const loadPluginEffect = <A>(name: string, load: () => Promise<A>): Effect.Effect<A, PluginPackageMissing> =>
  Effect.tryPromise({
    try: load,
    catch: (cause: unknown) =>
      new PluginPackageMissing({
        package: name,
        reason: cause instanceof Error ? cause.message : String(cause),
        hint: packageMissingHint,
      }),
  })
