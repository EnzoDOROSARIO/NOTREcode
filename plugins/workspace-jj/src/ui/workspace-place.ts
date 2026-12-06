import { IslandEvents, type IslandModule } from '@maocode/web-plugin'
import { WorkspacePlace } from './workspace-chip.ts'

/** dshfiles' "Own workspace" on the meter line (`thread.composer.meter`): the header Land's component, drawn as a place. */
export default { component: WorkspacePlace, events: IslandEvents } satisfies IslandModule
