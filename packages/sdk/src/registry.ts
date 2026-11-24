import type { ExposedOperations } from './generated/operations.ts'

/**
 * Operations callable by id with typed JSON values (`client.call('threads.create', { title })`). The first-party
 * exposed set is generated (`pnpm run sdk:gen`); a third-party plugin generates its own file with `--augment`, which
 * adds its operations here by declaration merging.
 */
export interface OperationRegistry extends ExposedOperations {}
