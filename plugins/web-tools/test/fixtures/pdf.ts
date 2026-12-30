/** A small PDF written in code: uncompressed, one Helvetica line per page. An empty page string has no text (a scan, here). */
export const makePdf = (options: { readonly title: string; readonly pages: ReadonlyArray<string> }): Uint8Array => {
  const count = options.pages.length
  const fontId = 3 + 2 * count
  const infoId = fontId + 1
  const escape = (text: string) => text.replaceAll('\\', '\\\\').replaceAll('(', '\\(').replaceAll(')', '\\)')
  const objects: Array<string> = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${options.pages.map((_, index) => `${3 + 2 * index} 0 R`).join(' ')}] /Count ${count} >>`,
  ]
  options.pages.forEach((text, index) => {
    const stream = text === '' ? '' : `BT /F1 12 Tf 20 100 Td (${escape(text)}) Tj ET`
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 1200 200] /Contents ${4 + 2 * index} 0 R /Resources << /Font << /F1 ${fontId} 0 R >> >> >>`,
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    )
  })
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Title (${escape(options.title)}) >>`)

  let body = '%PDF-1.4\n'
  const offsets = objects.map((object, index) => {
    const at = body.length
    body += `${index + 1} 0 obj\n${object}\nendobj\n`
    return at
  })
  const xref = body.length
  const entries = offsets.map(at => `${String(at).padStart(10, '0')} 00000 n \n`).join('')
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${entries}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info ${infoId} 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return new TextEncoder().encode(body)
}

export const paperTitle = 'A two-page test paper'
export const paperPages = [
  'Introduction: this paper claims a new method for long documents, and the first claim is measured below.',
  'Results: accuracy falls to 56.7% on the hard split, against 68.5% for the baseline method.',
]

export const twoPagePaper = makePdf({ title: paperTitle, pages: paperPages })

/** Bigger than the 1 024-byte limit the tests set. */
export const longPaper = makePdf({ title: 'Long', pages: ['x'.repeat(3_000)] })

export const scannedPaper = makePdf({ title: 'Scan', pages: ['', ''] })

export const damagedPaper = new TextEncoder().encode('%PDF-1.4\nnot a document\n%%EOF\n')

/** Served by the fixture server: path to the bytes and the media type they are sent with. */
export const pdfRoutes = new Map([
  ['/paper.pdf', { contentType: 'application/pdf', bytes: twoPagePaper }],
  ['/files/paper.pdf', { contentType: 'application/octet-stream', bytes: twoPagePaper }],
  ['/files/Paper.PDF', { contentType: 'binary/octet-stream', bytes: twoPagePaper }],
  ['/files/paper.bin', { contentType: 'application/octet-stream', bytes: twoPagePaper }],
  ['/big.pdf', { contentType: 'application/pdf', bytes: longPaper }],
  ['/scan.pdf', { contentType: 'application/pdf', bytes: scannedPaper }],
  ['/damaged.pdf', { contentType: 'application/pdf', bytes: damagedPaper }],
])
