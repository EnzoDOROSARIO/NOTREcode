export const toOutput = (row: { readonly id: string; readonly secret: string }) => {
  return { id: row.id, kind: 'thing' }
}
