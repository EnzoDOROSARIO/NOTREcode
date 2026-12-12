import { IslandEvents, type IslandModule } from '@notrecode/web-plugin'
import { TurnLand } from './workspace-chip.ts'

/** The newest finished turn's Land (`timeline.turn.footer`): the header chip's component, drawn as the turn's offer. */
export default { component: TurnLand, events: IslandEvents } satisfies IslandModule
