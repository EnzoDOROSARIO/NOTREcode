# Deployment and storage

## Local first (`MUST`)

One-command start, very quick boot, zero external services (T:1681: "think pi / pi-durable"). The local CLI never requires Alchemy, a cluster, Postgres, Redis, a VPN or a running web server. Budgets: [03-harness.md](03-harness.md#performance-budgets).

## Alchemy (`DECIDED`, T:2048 "we will use alchemy")

Alchemy is the deployment and provisioning tool for every non-local profile: switching between Cloudflare, AWS and a VPS should be easy. The repository ships **working Alchemy examples**, at minimum the user's personal deployments:

1. Cloudflare: Workers + Durable Objects control plane, R2 artifacts.
2. VPS: control plane + worker daemon.
3. AWS: control plane + worker (`DEFERRED` 2026-11-23: after Cloudflare and VPS).

Alchemy provisions infrastructure. It does not define runtime semantics: storage, durability and coordination guarantees remain the job of adapter plugins.

## Profiles (`PREFERRED`)

| Profile       | Storage                    | Durability                       | Execution                             | Notes                                                |
| ------------- | -------------------------- | -------------------------------- | ------------------------------------- | ---------------------------------------------------- |
| Minimal local | files / embedded SQLite    | local journal                    | local processes                       | default                                              |
| VPS / AWS     | SQLite or Postgres         | local journal or Effect Workflow | local + workers                       | optional Effect Cluster inside the installation      |
| Cloudflare    | Durable Object storage, R2 | Durable Objects                  | **external workers** for OS processes | Workers cannot spawn arbitrary processes or open UDP |

The same contracts run in every profile; capabilities differ and are advertised honestly.

## Storage capabilities (`OPEN`)

No giant SQL-shaped abstraction (T:1965). Adapters advertise specific guarantees: atomic append, compare-and-swap, transactions, leases, blobs, secondary indexes, full-text search. Operations declare which guarantees they need; configuration fails fast if a profile cannot provide them. Artifacts: filesystem, S3, R2.

## Operations

Backup with tested restore, export/import, local-to-cloud migration without changing resource identity, rolling upgrades with versioned protocols, a plugin lockfile.
