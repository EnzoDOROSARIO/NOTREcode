import { secretReferenceFormat } from '@notrecode/runtime-contracts/secret-reference'
import { settingKindKey } from '@notrecode/runtime-contracts/settings'
import { Schema } from 'effect'

/** `secret:ALIAS`, resolved server-side through the runtime's Secrets (`NOTRECODE_SECRET_<ALIAS>` by default). */
const SecretRef = Schema.String.check(
  Schema.isPattern(/^secret:[A-Za-z0-9_]+$/, { message: 'the API token is a secret reference such as secret:HCLOUD_TOKEN, never the token itself' }),
).annotate({ format: secretReferenceFormat, [settingKindKey]: 'secret' })

export const HetznerComputeOptions = Schema.Struct({
  /** The Hetzner Cloud API token as a reference. Default `secret:HCLOUD_TOKEN`. */
  token: Schema.optionalKey(SecretRef).annotate({ description: 'The Hetzner Cloud API token as a secret reference. Default `secret:HCLOUD_TOKEN`.' }),
  /** API base. Default `https://api.hetzner.cloud/v1`; tests point it at a local stub. */
  apiUrl: Schema.optionalKey(Schema.String).annotate({ description: 'The Hetzner Cloud API base URL. Default `https://api.hetzner.cloud/v1`.' }),
  /** Server type. Default `cx23` (2 vCPU, 4 GB, the cheapest x86 type in November 2026). */
  serverType: Schema.optionalKey(Schema.NonEmptyString).annotate({ description: 'The Hetzner server type a machine gets. Default `cx23` (2 vCPU, 4 GB).' }),
  /** Location when the spec names no `region`. Default `fsn1`. */
  location: Schema.optionalKey(Schema.NonEmptyString).annotate({ description: 'The Hetzner location when the spec names no region. Default `fsn1`.' }),
  /** Image when the spec names none. Default `ubuntu-24.04`. */
  image: Schema.optionalKey(Schema.NonEmptyString).annotate({ description: 'The server image when the spec names none. Default `ubuntu-24.04`.' }),
  /** SSH key names or ids in the Hetzner project, added to the server for debugging. Default none (no root login). */
  sshKeys: Schema.optionalKey(Schema.Array(Schema.String)).annotate({
    description: 'SSH key names or ids in the Hetzner project added to each server for debugging. Default none (no root login).',
  }),
  /**
   * The coordinator URL the server dials, when the enrollment URL is not reachable from the internet (a loopback or
   * LAN coordinator behind a tunnel). `{url}` in it becomes the enrollment URL. Default: the enrollment URL.
   */
  coordinatorUrl: Schema.optionalKey(Schema.String).annotate({
    description: 'The coordinator URL the server dials when the enrollment URL is not reachable from the internet; `{url}` becomes the enrollment URL.',
  }),
  /** Shell lines run as root by cloud-init before the worker starts. Default: install Node 24 from nodejs.org. */
  installCommand: Schema.optionalKey(Schema.String).annotate({
    description: 'Shell lines cloud-init runs as root before the worker starts. Default: install Node 24 from nodejs.org.',
  }),
  /**
   * The worker command, as shell words; `{url}` becomes the coordinator URL. Default `["notre", "worker", "join", "{url}"]`;
   * the adapter appends `--id`, `--home`, `--slots`, `--tools`, `--labels`.
   */
  workerCommand: Schema.optionalKey(Schema.NonEmptyArray(Schema.String)).annotate({
    description: 'The worker command as shell words; `{url}` becomes the coordinator URL. Default `notre worker join {url}`.',
  }),
  /** Tools the worker advertises. Default `node`. */
  tools: Schema.optionalKey(Schema.Array(Schema.String)).annotate({ description: 'Tools the worker on a Hetzner server advertises. Default `node`.' }),
  /**
   * Micro-dollars per hour a server costs, recorded with usage.record for budgets. Default 11000 (cx23 lists at
   * €0.0096/h excl. VAT in November 2026, rounded up). Set it when you change serverType.
   */
  costMicrosPerHour: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))).annotate({
    description: 'What a server costs for budgets, in micro-dollars per hour. Default 11000 (cx23); set it when you change serverType.',
  }),
  /** Status poll interval while the server boots. Default 2000. */
  pollIntervalMs: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 60_000 }))).annotate({
    description: 'How often the server status is polled while it boots, in milliseconds. Default 2000.',
  }),
  /** How long a server may take to reach `running`. Default 180000. */
  bootTimeoutMs: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3_600_000 }))).annotate({
    description: 'How long a server may take to reach running, in milliseconds. Default 180000.',
  }),
})
export type HetznerComputeOptions = typeof HetznerComputeOptions.Type
