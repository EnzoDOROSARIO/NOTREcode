export const maxRecordBytes = 65_535
export const headerBytes = 2

export const frameRecord = (record: Uint8Array): Uint8Array => {
  if (record.length > maxRecordBytes) throw new RangeError(`a ${record.length}-byte record exceeds the ${maxRecordBytes}-byte frame`)
  const frame = new Uint8Array(headerBytes + record.length)
  new DataView(frame.buffer).setUint16(0, record.length, false)
  frame.set(record, headerBytes)
  return frame
}

export const framedLength = (header: Uint8Array): number => new DataView(header.buffer, header.byteOffset, headerBytes).getUint16(0, false)
