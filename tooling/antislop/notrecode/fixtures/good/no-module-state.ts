import { processState } from '@notrecode/kernel/process-state'

const turns = processState({ key: 'fixtures/no-module-state#turns', make: () => new Map<string, string>() })
const labels: ReadonlyMap<string, string> = new Map([['a', 'A']])
const none: ReadonlyArray<string> = []
const kinds = new Set(['session', 'weekly'])

export const follow = (id: string) => {
  const local = new Map<string, string>()
  local.set(id, labels.get(id) ?? '')
  turns.set(id, kinds.has(id) ? 'kind' : (none[0] ?? ''))
  return local
}
