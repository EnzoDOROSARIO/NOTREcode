#!/bin/sh
# Reference solution: no mutation, disqualified entries dropped, normalized points and wins, full tiebreak.
cat > src/rank.js <<'JS'
const normalized = entry => ({
  ...entry,
  points: Math.round((entry.points ?? 0) * 100) / 100,
  wins: entry.wins ?? 0,
})

const order = (left, right) =>
  right.points - left.points || right.wins - left.wins || (left.name < right.name ? -1 : left.name > right.name ? 1 : 0)

/** Rank a leaderboard, best first; a disqualified entry is left out. */
export const rank = entries => entries.filter(entry => entry.disqualified !== true).map(normalized).sort(order)
JS
