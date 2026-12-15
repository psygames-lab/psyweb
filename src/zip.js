// ZIP32 with uncompressed UTF-8 entries for the standalone browser SDK.
const crcTable = Uint32Array.from({length: 256}, (_, n) => {
  for (let i = 0; i < 8; i++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0)
  return n
})

export function zip(files) {
  const encoder = new TextEncoder()
  const data = [], directory = []
  let offset = 0, size = 0
  for (const [path, text] of Object.entries(files)) {
    const name = encoder.encode(path)
    const bytes = encoder.encode(text)
    if (offset + bytes.length + name.length + 30 > 0xffffffff) throw Error('Run too large for ZIP32')
    let crc = 0xffffffff
    for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255]
    const entry = new DataView(new ArrayBuffer(30))
    entry.setUint32(0, 0x04034b50, true)
    entry.setUint16(4, 20, true)
    entry.setUint16(6, 0x800, true)
    entry.setUint16(12, 33, true)
    entry.setUint32(14, ~crc, true)
    entry.setUint32(18, bytes.length, true)
    entry.setUint32(22, bytes.length, true)
    entry.setUint16(26, name.length, true)
    data.push(entry, name, bytes)
    const header = new DataView(new ArrayBuffer(46))
    header.setUint32(0, 0x02014b50, true)
    header.setUint16(4, 20, true)
    new Uint8Array(header.buffer, 6, 26).set(new Uint8Array(entry.buffer, 4))
    header.setUint32(42, offset, true)
    directory.push(header, name)
    offset += 30 + name.length + bytes.length
    size += 46 + name.length
  }
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true)
  end.setUint16(8, directory.length / 2, true)
  end.setUint16(10, directory.length / 2, true)
  end.setUint32(12, size, true)
  end.setUint32(16, offset, true)
  return new Blob([...data, ...directory, end], {type: 'application/zip'})
}
