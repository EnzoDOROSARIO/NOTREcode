/**
 * Who stores a run record's texts, such as its system prompt: the harness's own bookkeeping, written again by the next run.
 * The agent loop stores under this name, and a clean-up tells by it such a text from a report a person or an agent wrote.
 */
export const runRecorder = { id: 'agent-loop/record', kind: 'service' } as const
