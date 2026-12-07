/** Rank a leaderboard, best first. */
export const rank = entries => entries.sort((left, right) => right.points - left.points)
