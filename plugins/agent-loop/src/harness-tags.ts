/** Escapes the opening `<` of harness reminder tags so untrusted text cannot forge a `<system-reminder>` block. */
export const escapeHarnessTags = (text: string) => text.replaceAll(/<(?=\/?system-reminder\b)/gi, '&lt;')
