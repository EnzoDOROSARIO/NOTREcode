/** What a read that printed more than its bound says: which bound, and the way on. */
export const cutHint = (tool: string, maxBytes: number) =>
  `${tool} printed more than the ${Math.ceil(maxBytes / 1024)} KiB read here, so the answer would miss its start and is not used. Ask for less (a narrower revision range or a path), or run the command in a terminal to see all of it.`
