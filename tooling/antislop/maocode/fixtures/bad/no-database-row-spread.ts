export const toOutput = (row: { readonly id: string; readonly secret: string }) => {
  return { ...row, kind: 'thing' }
}
