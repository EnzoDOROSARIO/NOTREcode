import { Schema } from 'effect'

/**
 * What one profile contributes, and what a `use` entry can narrow (`"full[plugins]"`): its plugin switches and configs,
 * its approval mode, its declared accounts. Appearance (`layout`, `theme`) and `packs` describe a profile, never its
 * parents, so they are not parts.
 *
 * It lives alone because both ends of the profile code name it — the config Schema that declares it and the
 * `extends`/`use` resolution that grades it — and a value imported across that cycle would run before it was built.
 */
export const ProfileParts = Schema.Literals(['plugins', 'approvals', 'accounts'])
export type ProfilePart = typeof ProfileParts.Type
