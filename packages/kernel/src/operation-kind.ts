import type { AnyOperation, Kind, OperationDef, StreamKind, UnaryKind } from './operation.ts'

const isStreaming = (kind: Kind): kind is StreamKind => kind === 'stream' || kind === 'subscription'

// oxlint-disable-next-line typescript/no-explicit-any -- narrows the erased registry type for transports
export const isUnaryOperation = (operation: AnyOperation): operation is OperationDef<any, any, any, UnaryKind> => !isStreaming(operation.kind)

// oxlint-disable-next-line typescript/no-explicit-any -- narrows the erased registry type for transports
export const isStreamingOperation = (operation: AnyOperation): operation is OperationDef<any, any, any, StreamKind> => isStreaming(operation.kind)
