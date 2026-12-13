import { exposeTools, type ToolExposure } from '@notrecode/runtime-contracts/exposure'
import { cacheDelete, cacheGet, cachePut, cacheStats } from './contracts.ts'
import { cacheEnroll } from './enroll.ts'

/**
 * The five operations on every channel from one declaration: agent tool, MCP tool, the generated `notre cache get|put|
 * delete|stats|enroll` commands (flags from the Schemas, `--yes` from `cache.delete`'s opt-in) and a web palette action.
 * `cache.get` and `cache.stats` are the reads; `cache.put` is the writer a machine with no R2 credentials uses instead of
 * the Worker; `cache.delete` is the documented way to forget a verdict the writer proved wrong; and `cache.enroll` is how a
 * machine gets its own signing key and the `trusted-keys.json` line a reviewer commits, so enrolling never means pasting a
 * seed into a second tool.
 *
 * The command spelling is the id's own, so the hint `notre cache delete <key> --yes` in a plan or a log is the command a
 * person types. Nothing here is `featured`: a shared cache is a server's opt-in, not an everyday command.
 */
const entries: ReadonlyArray<ToolExposure> = [
  {
    _tag: 'Tool',
    operation: cacheGet.id,
    title: 'Read one shared cache entry',
    cli: { path: ['cache', 'get'], positional: ['key'] },
    render: {
      _tag: 'Text',
      lines: ['{key|missing:no entry stored for this key; store one with notre cache put <key> --body <json>}', '{key}  stored {storedAt|time}', '{body}'],
    },
  },
  {
    _tag: 'Tool',
    operation: cachePut.id,
    title: 'Store one shared cache entry',
    cli: { path: ['cache', 'put'], positional: ['key'] },
    render: { _tag: 'Text', lines: ['{key}  stored {storedAt|time}'] },
  },
  {
    _tag: 'Tool',
    operation: cacheDelete.id,
    title: 'Forget one shared cache entry',
    destructive: true,
    cli: { path: ['cache', 'delete'], positional: ['key'] },
    render: { _tag: 'Text', lines: ['{removed|yes:removed the entry|no:no entry is stored under this key}'] },
  },
  {
    _tag: 'Tool',
    operation: cacheStats.id,
    title: 'Shared cache usage',
    cli: { path: ['cache', 'stats'] },
    render: {
      _tag: 'Text',
      lines: ['{entries} entries, {characters} characters', 'oldest {oldest|default:none}', 'newest {newest|default:none}', 'bound {maxEntries} entries'],
    },
  },
  {
    _tag: 'Tool',
    operation: cacheEnroll.id,
    title: 'Enroll this machine as a cache writer',
    cli: { path: ['cache', 'enroll'], positional: ['name'] },
    render: {
      _tag: 'Text',
      lines: [
        '{line}',
        '{created|yes:generated this machine’s signing key}{created|no:reused the signing key already enrolled} as secret:CACHE_SIGNING',
        {
          status:
            'Commit this line to tooling/cache/trusted-keys.json: a gate then accepts the passes this machine signs, and no machine holds the owner credential.',
        },
      ],
    },
  },
]

export const exposures = exposeTools({ name: 'cache', entries })
