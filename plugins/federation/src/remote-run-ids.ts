import type { Json } from './redaction.ts'

/**
 * `notre://<owner>/thread/<thread>/run/<runId>`: a run the owner installation holds. The thread part is the resource whose
 * grant authorizes the call, so routing a run needs no extra registry, and the id never collides with a local run id.
 */
const remoteRunPattern = /^(notre:\/\/z[1-9A-HJ-NP-Za-km-z]+\/thread\/[A-Za-z0-9_-]+)\/run\/([^/\s]+)$/

/** Payload fields of a run record: they name things inside one installation and are passed through as the host wrote them. */
const opaqueKeys = new Set(['input', 'output', 'pin'])

export interface RemoteRunId {
  /** The owner-keyed thread resource id the run belongs to. */
  readonly resource: string
  /** The host's own run id. */
  readonly runId: string
}

export interface QualifyOptions {
  readonly resource: string
  /** The thread id the resource names inside its owner's installation: answers that carry it are rewritten to the resource. */
  readonly localThread: string
}

export class RemoteRunIds {
  static readonly of = (options: RemoteRunId): string => `${options.resource}/run/${options.runId}`

  static readonly parse = (value: string): RemoteRunId | undefined => {
    const match = remoteRunPattern.exec(value)
    const resource = match?.[1]
    const runId = match?.[2]
    if (resource === undefined || runId === undefined) return undefined
    return { resource, runId }
  }

  /**
   * A host answer in the caller's terms: the thread field it names becomes the resource id and every run id inside it
   * becomes a remote run id, so the caller can read, watch and act on the run without knowing the host's local ids.
   */
  static readonly qualify = (json: Json, options: QualifyOptions): Json => {
    const fieldOf = (key: string, value: Json): Json => {
      if (opaqueKeys.has(key)) return value
      if (key === 'threadId' && value === options.localThread) return options.resource
      if ((key === 'runId' || key === 'parentRunId') && typeof value === 'string' && RemoteRunIds.parse(value) === undefined) {
        return RemoteRunIds.of({ resource: options.resource, runId: value })
      }
      return walk(value)
    }
    const walk = (value: Json): Json => {
      if (Array.isArray(value)) return value.map(each => walk(each))
      if (value === null || typeof value !== 'object') return value
      const entries: Record<string, Json> = {}
      for (const [name, field] of Object.entries(value)) entries[name] = fieldOf(name, field)
      return entries
    }
    return walk(json)
  }
}
