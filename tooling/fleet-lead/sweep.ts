export const decideSweep = (input: { owner: string | null; alive: boolean | null; now: number; lastActivity: number | null }): 'keep' | 'eligible' => {
  if (!input.owner || input.owner !== input.owner.trim() || input.owner === '_lander' || input.alive !== false) return 'keep'
  if (input.lastActivity === null || !Number.isFinite(input.lastActivity) || !Number.isFinite(input.now)) return 'keep'
  if (input.lastActivity < 0 || input.now < input.lastActivity) return 'keep'
  return input.now - input.lastActivity >= 10 * 60 * 1000 ? 'eligible' : 'keep'
}
