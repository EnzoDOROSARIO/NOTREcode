import { Config, Effect, FileSystem } from 'effect'
import { Runner } from './runner.ts'

/**
 * The shard helpers' one reader for `lander.conf` (written by setup-lander.ts): the merged effective value of each
 * LANDER_* key (the config file wins over the inherited environment, as sourcing it in the shell did), and why the
 * file named by LANDER_CONFIG could not be read. SHARD_* keys stay the caller's own explicit overrides.
 */

/** An environment variable with the shell's `${NAME:-default}` rule: unset or empty takes the default. */
export const envString = (name: string, fallback = '') =>
  Config.String(name).pipe(
    Config.withDefault(fallback),
    Effect.map(value => (value === '' ? fallback : value)),
  )

export const loadLanderVars = Effect.fn('lander config read')(function* (input: { readonly keys: ReadonlyArray<string> }) {
  const fs = yield* FileSystem.FileSystem
  const values: Record<string, string> = {}
  for (const key of input.keys) values[key] = yield* envString(key)
  const configPath = yield* Config.String('LANDER_CONFIG').pipe(Config.withDefault(''))
  if (configPath === '') return { configWhy: '', values }
  if (!(yield* fs.exists(configPath))) return { configWhy: `LANDER_CONFIG=${configPath} does not exist`, values }
  const sourced = yield* Runner.capture({
    command: 'bash',
    args: ['-c', 'f=$1; shift; . "$f" >/dev/null 2>&1; for k in "$@"; do printf "%s=%s\\n" "$k" "${!k-}"; done', 'sh', configPath, ...input.keys],
  })
  if (sourced.code !== 0) return { configWhy: '', values }
  for (const line of sourced.stdout.split('\n')) {
    if (line === '') continue
    const at = line.indexOf('=')
    if (at === -1) continue
    values[line.slice(0, at)] = line.slice(at + 1)
  }

  return { configWhy: '', values }
})
