import { Schema } from 'effect'

export const SshHost = Schema.Struct({
  /** Stable name machines refer to (`compute.get` shows it in the handle). */
  name: Schema.NonEmptyString,
  /** What ssh dials: `user@host` or a `Host` alias from ~/.ssh/config. */
  target: Schema.NonEmptyString,
  port: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65_535 }))),
  /** Absolute path of the private key; omitted uses the ssh agent and ~/.ssh/config. */
  identityFile: Schema.optionalKey(Schema.String),
  /** `spec.region` picks hosts with this region. */
  region: Schema.optionalKey(Schema.String),
  /**
   * The worker command on the host, as shell words; `{url}` becomes the coordinator URL. Default
   * `["mao", "worker", "join", "{url}"]`; the adapter appends `--id`, `--home`, `--slots`, `--tools`, `--labels`.
   */
  workerCommand: Schema.optionalKey(Schema.NonEmptyArray(Schema.String)),
  /** A shell line run once per machine before the worker starts (installing `mao`, warming a cache). */
  installCommand: Schema.optionalKey(Schema.String),
  /** Where machine directories go on the host. Default `.maocode-compute` under the login directory. */
  homeRoot: Schema.optionalKey(Schema.String),
  /** Micro-dollars per hour this host is billed at while a machine runs on it. Default 0. */
  costMicrosPerHour: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
})
export type SshHost = typeof SshHost.Type

export const SshComputeOptions = Schema.Struct({
  /** Absolute path of the ssh client (`/usr/bin/ssh`). A bare name is refused: PATH lookups are not trusted here. */
  sshPath: Schema.optionalKey(Schema.String),
  hosts: Schema.optionalKey(Schema.Array(SshHost)),
  /** Seconds ssh waits to connect. Default 10. */
  connectTimeoutSeconds: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 600 }))),
  /** Tools the worker advertises. Default `node`. */
  tools: Schema.optionalKey(Schema.Array(Schema.String)),
})
export type SshComputeOptions = typeof SshComputeOptions.Type
