import { IslandEvents, type IslandModule } from '@notrecode/web-plugin'
import { ThreadListLanding } from './thread-list.ts'

/** The phone's landing (`shell.phone-landing`): the threads to resume above the new-thread composer. */
export default { component: ThreadListLanding, events: IslandEvents } satisfies IslandModule
