import { Semaphore } from 'effect'

const turns = new Map<string, string>()
export const seen = new Set<string>()
let generation = 0
const hosted: Array<string> = []
const lock = Semaphore.makeUnsafe(1)

export const follow = (id: string) => {
  generation += 1
  turns.set(id, String(generation))
  hosted.push(id)
  return lock
}
