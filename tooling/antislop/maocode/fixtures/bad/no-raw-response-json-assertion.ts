export const load = async (response: Response) => (await response.json()) as { readonly id: string }
