import { EventBuses } from './bus.ts'
import type { EventBusSettings } from './settings.ts'
import { layerSqlite } from './sqlite.ts'

/** The bus a runtime provides for its settings; `sqlite` needs the runtime's `SqlClient`. */
export const layerFromSettings = (settings: EventBusSettings = {}) =>
  settings.backend === 'sqlite'
    ? layerSqlite({
        capacity: settings.capacity,
        pollIntervalMs: settings.pollIntervalMs,
        pruneEveryMs: settings.pruneEveryMs,
        retention: settings.retention,
      })
    : EventBuses.layerInProcess({ capacity: settings.capacity })
