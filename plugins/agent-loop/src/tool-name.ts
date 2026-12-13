/** Model tool names allow `[A-Za-z0-9_-]{1,64}`; operation ids use dots. */
export const toolNameOf = (operationId: string) => operationId.replaceAll(/[^A-Za-z0-9_-]/g, '_').slice(0, 64)
