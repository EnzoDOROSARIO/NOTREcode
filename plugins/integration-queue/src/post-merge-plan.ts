/**
 * X1's single moved-check plan: the slow, reversible checks whose red M1 can scope by dependency and that the
 * post-merge backstop owns. One check family moves at a time (the rollout in refusal-2pct/briefs/
 * own-red-post-merge-backstop.md); a global tree guard never appears here, because M1 cannot scope its red and it
 * stays pre-merge. The post-merge job refuses any file whose test map inputs are unknown even if it is listed here.
 */
export interface PostMergeFamily {
  readonly name: string
  readonly checks: ReadonlyArray<string>
}

/** The one list: `generated-map` is the feature-map test whose fix is the one-line `node --run map --fix` regeneration. */
export const postMergeFamilies: ReadonlyArray<PostMergeFamily> = [{ name: 'generated-map', checks: ['verification/test/feature-map.test.ts'] }]
