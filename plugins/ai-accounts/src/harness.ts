/**
 * The harness surface a view reads: the inventory rows and their providers (`version-contract.ts`) beside the update
 * plan and its operations (`version-update-contract.ts`), and the maintenance consent, receipts and fleet operations
 * (`maintenance-contract.ts`). One entry, so Settings › Harnesses imports the operations it calls and no notification,
 * kernel service or registry code.
 */
export * from './version-contract.ts'
export * from './version-update-contract.ts'
export * from './maintenance-contract.ts'
