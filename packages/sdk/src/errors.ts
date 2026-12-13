import {
  ApprovalRequired,
  InvalidInput,
  OperationDenied,
  OperationFailed,
  PlanDrift,
  ResolutionError,
  type InvokeError,
  type WireError,
} from '@notrecode/kernel/errors'
import { Disconnected, ProtocolError, Unauthenticated } from '@notrecode/transport/client'

export { ApprovalRequired, InvalidInput, OperationDenied, OperationFailed, PlanDrift, ResolutionError } from '@notrecode/kernel/errors'
export { Disconnected, ProtocolError, Unauthenticated } from '@notrecode/transport/client'
export { errorHint, type HintChannel } from '@notrecode/runtime-contracts/error-hints'

/** What any SDK call can fail with besides the operation's own typed error. */
export type SdkError = InvokeError | Disconnected | Unauthenticated | ProtocolError

/** What a call by id can fail with: the operation's own error arrives encoded inside `OperationFailed`. */
export type EncodedCallError = WireError | Disconnected | Unauthenticated | ProtocolError

const isEncodedCallError = (error: unknown): error is EncodedCallError =>
  error instanceof OperationDenied ||
  error instanceof ApprovalRequired ||
  error instanceof ResolutionError ||
  error instanceof InvalidInput ||
  error instanceof PlanDrift ||
  error instanceof OperationFailed ||
  error instanceof Disconnected ||
  error instanceof Unauthenticated ||
  error instanceof ProtocolError

/** A remote call by id fails with the operation's raw encoded error; wrap it like the kernel's encoded boundary does. */
export const asEncodedCallError =
  (operationId: string) =>
  (error: unknown): EncodedCallError =>
    isEncodedCallError(error) ? error : new OperationFailed({ operationId, error })
