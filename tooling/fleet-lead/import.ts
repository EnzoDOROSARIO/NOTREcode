export const bookmarkGlobArgument = (input: { readonly glob: string }): string => `glob:${JSON.stringify(input.glob)}`
