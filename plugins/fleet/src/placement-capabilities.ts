/**
 * What a worker advertises about the machine and the checkouts it holds, as placement reads it. Two fields, two rules:
 * `arch` is a requirement a caller may put on the work, and `repositories` is a preference that only reorders choices
 * that already cost the same.
 */
export interface AdvertisedCapabilities {
  /** The architecture this worker attests; `undefined` on a worker from before the field, or off Node. */
  readonly arch?: string | undefined
  /** Keys of the checkouts this worker holds; absent on a worker from before the field, never "holds none". */
  readonly repositories?: ReadonlyArray<string> | undefined
}

/** The architecture a caller requires of a worker, if it requires one. */
export interface ArchitectureRequirement {
  readonly arch?: string | undefined
}

/**
 * The one rule for both halves of a placement, so the atomic `admit`, the automatic pick, the eligible-worker list a run
 * and its replacements read, and the frame-level check before a shard is sent all agree:
 *
 * - `arch` is hard. A worker that reported none, or another one, never takes the work, and the work never falls back to
 *   this process or to a machine that cannot attest it.
 * - a repository is soft. It decides nothing, refuses nothing and is never counted as synced bytes; it only sorts a
 *   worker that holds the checkout ahead of one that does not, when the rest of the ranking ties.
 */
export class PlacementCapabilities {
  /** Whether a worker may take work with this requirement. No requirement matches every worker, including one that reported no architecture. */
  static readonly attests = (capabilities: AdvertisedCapabilities, requirements: ArchitectureRequirement): boolean =>
    requirements.arch === undefined || capabilities.arch === requirements.arch

  /** Whether a worker advertises the preferred checkout. Nothing preferred is never a reason to refuse anybody. */
  static readonly holds = (capabilities: AdvertisedCapabilities, repository: string | undefined): boolean =>
    repository === undefined || capabilities.repositories?.includes(repository) === true

  /**
   * The key a preference contributes to a ranking: 0 for a worker holding the checkout, 1 for one that does not, so a
   * ranking that ties on everything else keeps the order it already had.
   */
  static readonly repositoryRank = (capabilities: AdvertisedCapabilities, repository: string | undefined): number =>
    PlacementCapabilities.holds(capabilities, repository) ? 0 : 1
}
