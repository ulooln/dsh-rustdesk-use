import { readFile } from 'node:fs/promises'
import { crc32, deflateRawSync } from 'node:zlib'
import { sha256 } from './wire.mjs'
import pkg from './package.json' with { type: 'json' }

export const kitVersion = pkg.version
if (!/^\d+\.\d+\.\d+(?:-beta\.\d+)?$/.test(kitVersion)) throw new Error('桌面助手版本号无效。')
const filename = 'dsh-rustdesk-use-windows-' + kitVersion + '.zip'
const files = [
  'runner.mjs','wire.mjs','sandbox.mjs','desktop-channel.mjs','desktop-helper.mjs',
  'desktop-setup.ps1','Install-Desktop.cmd','Remove-Desktop.cmd','LICENSE','THIRD_PARTY.md'
]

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
  const entries = new Map()
  for (const name of files) {
    const bytes = await read(name)
    entries.set(name, name.endsWith('.cmd') ? Buffer.from(bytes.toString().replace(/\r?\n/g,'\r\n')) : bytes)
  }
  const source = (await read('desktop-window.cs')).toString()
  const helper = entries.get('desktop-helper.mjs').toString()
  if (!helper.includes('/*window-source*/null')) throw new Error('缺少窗口组件入口。')
  entries.set('desktop-helper.mjs',Buffer.from(helper.replace('/*window-source*/null',()=>JSON.stringify(source))))
  const acl = await read('vendor/windows-acl.mjs')
  entries.set('windows-acl-' + sha256(acl).slice(0,16) + '.mjs',acl)
  entries.set('README.md',await read('docs/windows.md'))
  entries.set('package.json',Buffer.from(JSON.stringify({name:pkg.name,version:kitVersion,type:'module'})+'\n'))
  const hashes = Object.fromEntries([...entries].map(([name,data]) => [name,sha256(data)]))
  entries.set('desktop-manifest.json',Buffer.from(JSON.stringify({version:kitVersion,hashes},null,2)+'\n'))
  const bytes = zip(entries)
  return { filename, version:kitVersion, sha256:sha256(bytes), bytes,
    manifestHash:sha256(entries.get('desktop-manifest.json')) }
}

let cached
export function desktopKit() {
  return cached ??= build().catch(err => { cached = undefined; throw err })
}
