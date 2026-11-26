import { Schema } from 'effect'

const CliOverride = Schema.Struct({ binary: Schema.String, args: Schema.optionalKey(Schema.Array(Schema.String)) })
const Millis = Schema.Int.check(Schema.isGreaterThan(0))

export const AiAccountsOptions = Schema.Struct({
  /** Where new private profiles go (`<root>/<kind>/<id>`). Default: `$MAOCODE_HOME/ai-accounts/profiles`, else `~/.maocode/…`. */
  profilesRoot: Schema.optionalKey(Schema.String),
  /** The default `accounts.select` strategy: priority (default), most-remaining, round-robin, sticky, or a contributed one. */
  strategy: Schema.optionalKey(Schema.String),
  /**
   * Re-read stale auth status and quota on `accounts.select` through the CLIs (at most one process per stale account and
   * TTL, no tokens), waiting at most `probeDeadlineMs`. Default true. False: routing uses only what `accounts.status`,
   * `accounts.quota`, turn reports and runtime refusals recorded.
   */
  probeOnSelect: Schema.optionalKey(Schema.Boolean),
  /** How long a select waits for its stale reads before routing on the recorded readings; the reads still land. Default 2 s. */
  probeDeadlineMs: Schema.optionalKey(Millis),
  /** A recorded auth status is re-read after this. Default 5 minutes. */
  statusTtlMs: Schema.optionalKey(Millis),
  /** A recorded quota is re-read after this, or as soon as one of its plan windows resets. Default 5 minutes. */
  quotaTtlMs: Schema.optionalKey(Millis),
  /**
   * Also refresh stale local accounts in the background every this many milliseconds (`accounts.refresh`), so selects
   * rarely wait. Off by default: it spends process starts while nobody routes.
   */
  refreshIntervalMs: Schema.optionalKey(Millis),
  /** How long a runtime-reported exhaustion lasts when the provider reported no reset. Default 15 minutes. */
  exhaustedCooldownMs: Schema.optionalKey(Millis),
  /**
   * How long a status or quota read may hold the caller. A CLI that never answers (measured: `codex login status` stuck
   * after a fresh login) makes the reading `unknown` with the command to run by hand, never a hung command. Default 5 s.
   */
  probeTimeoutMs: Schema.optionalKey(Millis),
  /** Per CLI call that is not a probe (a login, a turn's own helper). Default 20 s. */
  cliTimeoutMs: Schema.optionalKey(Millis),
  /** For `accounts.login` in interactive mode. Default 15 minutes. */
  loginTimeoutMs: Schema.optionalKey(Millis),
  /** Override a CLI binary (and leading args) per kind. */
  cli: Schema.optionalKey(
    Schema.Struct({
      claude: Schema.optionalKey(CliOverride),
      codex: Schema.optionalKey(CliOverride),
      opencode: Schema.optionalKey(CliOverride),
      copilot: Schema.optionalKey(CliOverride),
      vibe: Schema.optionalKey(CliOverride),
    }),
  ),
  /** External agent id → account kind it runs as. Default `{ 'claude-code': 'claude', codex: 'codex', opencode: 'opencode', copilot: 'copilot', vibe: 'vibe' }`; `{}` turns the integration off. */
  agents: Schema.optionalKey(Schema.Record(Schema.String, Schema.Literals(['claude', 'codex', 'opencode', 'copilot', 'vibe']))),
  /**
   * Also lease accounts whose CLI profile lives on a fleet worker (`accounts.add { host }`); the turn then runs on that
   * worker, through `fleet.exec`. Off by default: it needs a connected worker, and it spends that machine's time.
   */
  remoteTurns: Schema.optionalKey(Schema.Boolean),
})
export type AiAccountsOptions = typeof AiAccountsOptions.Type
