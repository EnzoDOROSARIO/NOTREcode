import { IslandEvents, type IslandModule } from '@maocode/web-plugin'
import { urlParams } from './list-url.ts'
import { ThreadListLanding } from './thread-list.ts'

/** The phone's landing (`shell.phone-landing`): the threads to resume above the new-thread composer. */
export default { component: ThreadListLanding, events: IslandEvents, urlParams } satisfies IslandModule
