import { IslandEvents, type IslandModule } from '@maocode/web-plugin'
import { priceTag } from './chip.ts'

/** The price tag's phone seat: the meter line under the composer card, where the control row has no room left. */
export default { component: priceTag('meter'), events: IslandEvents } satisfies IslandModule
