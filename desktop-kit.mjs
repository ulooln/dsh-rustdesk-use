import { readFile } from 'node:fs/promises'
import { helperFiles } from './desktop-helper.mjs'
import { crc32, deflateRawSync } from 'node:zlib'
import { sha256 } from './wire.mjs'
import pkg from './package.json' with { type: 'json' }

export const kitVersion = pkg.version
if (!/^\d+\.\d+\.\d+(?:-beta\.\d+)?$/.test(kitVersion)) throw new Error('桌面助手版本号无效。')
const filename = 'dsh-rustdesk-use-windows-' + kitVersion + '.zip'


// Small, fixed list of ASCII names. No client paths or per-machine data enter the archive.
// ZIP32 headers with a fixed DOS date and no extra fields.
function zip(entries) {
  const local = [], central = []
  let offset = 0
  for (const [name, bytes] of entries) {
    const label = Buffer.from(name, 'ascii')
    const data = deflateRawSync(bytes)
    const header = Buffer.alloc(30)
    header.writeUInt32LE(0x04034b50)
    header.writeUInt16LE(20, 4)
    header.writeUInt16LE(8, 8)
    header.writeUInt16LE(33, 12)
    header.writeUInt32LE(crc32(bytes), 14)
    header.writeUInt32LE(data.length, 18)
    header.writeUInt32LE(bytes.length, 22)
    header.writeUInt16LE(label.length, 26)
    const record = Buffer.alloc(46)
    record.writeUInt32LE(0x02014b50)
    record.writeUInt16LE(20, 4)
    header.copy(record, 6, 4)
    record.writeUInt32LE(offset, 42)
    local.push(header, label, data)
    central.push(record, label)
    offset += header.length + label.length + data.length
  }
  const index = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(entries.size, 8)
  end.writeUInt16LE(entries.size, 10)
  end.writeUInt32LE(index.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...local, index, end])
}

async function build() {
  // Report only the fixed package entry, never a local path or an OS error string.
  const read = async name => {
    try { return await readFile(new URL('./' + name, import.meta.url)) }
    catch (err) { err.kitFile = name; throw err }
  }
  const entries = await helperFiles(kitVersion, read, sha256)
  const bytes = zip(entries)
  return { filename, version:kitVersion, sha256:sha256(bytes), bytes,
    manifestHash:sha256(entries.get('desktop-manifest.json')) }
}

let cached
export function desktopKit() {
  return cached ??= build().catch(err => { cached = undefined; throw err })
}
