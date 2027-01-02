// Standalone: the exact same fixed implementation runs next to the data on
// either endpoint. There is no general-purpose archive import or command API.
import * as fs from 'node:fs/promises'
import { constants } from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createDeflateRaw, createInflateRaw, crc32, deflateRawSync, inflateRawSync } from 'node:zlib'
import { pipeline } from 'node:stream/promises'

const block = 256 * 1024
// These formats already carry compressed data. Store their bytes directly
// while retaining ZIP's single SFTP stream, CRC and directory metadata.
const precompressed = /\.(?:jpe?g|webp|png|gif|avif|heic|mp[34]|m4[av]|mkv|webm|flac|zip|gz|xz|zst|bz2|7z|rar|npz)$/i
const max32 = 0xffffffff
const threshold = 0xff000000 // Allow for DEFLATE expansion before the 4 GiB boundary.
const maxEntries = 1000000
const requireZip = (valid, reason = 'INVALID') => {
  if (!valid) throw new Error(reason)
}
const u16 = (n) => {
  const b = Buffer.alloc(2)
  b.writeUInt16LE(n)
  return b
}
const u32 = (n) => {
  const b = Buffer.alloc(4)
  b.writeUInt32LE(n)
  return b
}
const u64 = (n) => {
  const b = Buffer.alloc(8)
  b.writeBigUInt64LE(BigInt(n))
  return b
}
const wide = (n) => {
  const x = Number(n)
  requireZip(Number.isSafeInteger(x) && x >= 0)
  return x
}
const combine = (...parts) => Buffer.concat(parts)
const readonly = constants.O_RDONLY | (constants.O_NOFOLLOW || 0)
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
function component(s) {
  requireZip(
    typeof s === 'string' &&
      s.length > 0 &&
      s.length <= 255 &&
      s !== '.' &&
      s !== '..' &&
      s.isWellFormed() &&
      !/[\/\\<>:"|?*\0-\x1f]|[. ]$/.test(s) &&
      !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(s) &&
      !/^\.dsh-[0-9a-f-]{36}\.part$/i.test(s),
    'NAME',
  )
  return s
}
async function regular(p) {
  const st = await fs.lstat(p)
  requireZip(st.isFile() || st.isDirectory(), 'LINK')
  return st
}
async function safeParent(p) {
  requireZip(path.isAbsolute(p) && path.normalize(p) === p, 'PATH')
  let dir = path.dirname(p)
  while (dir !== path.dirname(dir)) {
    requireZip((await regular(dir)).isDirectory(), 'LINK')
    dir = path.dirname(dir)
  }
}
async function read(h, at, n) {
  const data = Buffer.allocUnsafe(n)
  for (let i = 0; i < n; ) {
    const { bytesRead } = await h.read(data, i, n - i, at + i)
    requireZip(bytesRead > 0, 'CHANGED')
    i += bytesRead
  }
  return data
}
async function write(h, data, at) {
  for (let i = 0; i < data.length; ) {
    const { bytesWritten } = await h.write(data, i, data.length - i, at + i)
    requireZip(bytesWritten > 0, 'WRITE')
    i += bytesWritten
  }
}
function changed(a, b) {
  requireZip(a.ino === b.ino && a.dev === b.dev && a.size === b.size && a.mtimeMs === b.mtimeMs, 'CHANGED')
}
function header(f, central) {
  const { size, compressed, offset, dir, crc, time, date, name, method } = f
  const big = size >= threshold
  const largeOffset = central && offset >= max32
  const extra = combine(...(big ? [u64(size), u64(compressed)] : []), ...(largeOffset ? [u64(offset)] : []))
  const ext = extra.length ? combine(u16(1), u16(extra.length), extra) : extra
  const normal = combine(
    u16(extra.length ? 45 : 20),
    u16(0x800),
    u16(method),
    u16(time),
    u16(date),
    u32(crc),
    u32(big ? max32 : compressed),
    u32(big ? max32 : size),
    u16(name.length),
    u16(ext.length),
  )
  return central
    ? combine(
        u32(0x02014b50),
        u16(45),
        normal,
        u16(0),
        u16(0),
        u16(0),
        u32(dir ? 16 : 0),
        u32(largeOffset ? max32 : offset),
        name,
        ext,
      )
    : combine(u32(0x04034b50), normal, name, ext)
}

// Use ZIP64 where a 16/32 bit entry count, offset or size would overflow.
export function zipTrailer(count, start, size) {
  const zip64 = count >= 65535 || start >= max32 || size >= max32
  const ext = zip64
    ? combine(
        u32(0x06064b50),
        u64(44),
        u16(45),
        u16(45),
        u32(0),
        u32(0),
        u64(count),
        u64(count),
        u64(size),
        u64(start),
        u32(0x07064b50),
        u32(0),
        u64(start + size),
        u32(1),
      )
    : Buffer.alloc(0)
  const n = Math.min(count, 65535)
  return combine(
    ext,
    u32(0x06054b50),
    u16(0),
    u16(0),
    u16(n),
    u16(n),
    u32(Math.min(size, max32)),
    u32(Math.min(start, max32)),
    u16(0),
  )
}

// Use the same canonical order for the snapshot taken while packing and
// for rechecking a tree on a later connection. Never follow a link.
async function children(p) {
  const names = (await fs.readdir(p, { encoding: 'buffer' })).map((b) => component(utf8.decode(b))).sort()
  requireZip(new Set(names.map((n) => n.toLowerCase())).size === names.length, 'NAME')
  return names
}
function member(hash, relative, dir, size) {
  if (relative || dir) hash.update(JSON.stringify([relative, dir, size]) + '\n')
}

// Hash on the machine holding the file. Do not send the already copied
// prefix back through the tunnel. A staged file must have a single link.
async function proof(job, step) {
  const sum = createHash('sha256')
  // Compare the exact same extent on both machines. Bound the result even
  // for very large files. No file data or per-block SSH calls are needed.
  const { compareBytes, segmentSize } = job
  const segments = compareBytes == null ? undefined : []
  if (segments)
    requireZip(
      Number.isSafeInteger(compareBytes) &&
        compareBytes >= 0 &&
        Number.isSafeInteger(segmentSize) &&
        segmentSize >= block &&
        segmentSize % block === 0 &&
        Math.ceil(compareBytes / segmentSize) <= 8192,
      'LIMIT',
    )
  let segment
  let bytes = 0,
    entries = 0,
    prefix
  async function visit(p, relative, depth) {
    requireZip(depth <= 512, 'LIMIT')
    const before = await regular(p)
    const dir = before.isDirectory()
    if (segments) requireZip(!dir && compareBytes <= before.size, 'CHANGED')
    if (job.staged && !dir) requireZip(before.nlink === 1, 'LINK')
    member(sum, relative, dir, dir ? 0 : before.size)
    await step(entries, bytes, bytes, 'resuming')
    if (dir) {
      for (const name of await children(p)) await visit(path.join(p, name), relative + '/' + name, depth + 1)
    } else {
      const input = await fs.open(p, readonly)
      try {
        changed(before, await input.stat())
        for (let at = 0; at < before.size; ) {
          const data = await read(input, at, Math.min(block, before.size - at))
          if (segments && at < compareBytes) {
            segment ??= createHash('sha256')
            segment.update(data.subarray(0, Math.min(data.length, compareBytes - at)))
            const end = at + data.length
            if (end >= compareBytes || end % segmentSize === 0) {
              segments.push(segment.digest('hex'))
              segment = undefined
            }
          }
          if (!relative && job.prefix != null && job.prefix >= at && job.prefix <= at + data.length)
            prefix = sum
              .copy()
              .update(data.subarray(0, job.prefix - at))
              .digest('hex')
          sum.update(data)
          at += data.length
          bytes += data.length
          await step(entries, bytes, bytes, 'resuming')
        }
        changed(before, await input.stat())
      } finally {
        await input.close()
      }
    }
    entries++
    changed(before, await regular(p))
  }
  await visit(job.source, '', 0)
  if (job.prefix === 0) prefix = createHash('sha256').digest('hex')
  return { entries, bytes, hash: sum.digest('hex'), prefix, ...(segments && { segments }) }
}

async function pack(job, step) {
  const { source, output } = job
  const sourceHash = createHash('sha256')
  const zip = await fs.open(output, 'wx', 0o600)
  let offset = 0,
    entries = 0,
    bytes = 0,
    centralSize = 0
  const records = []
  async function put(b) {
    await write(zip, b, offset)
    offset += b.length
  }
  async function visit(p, key, depth, relative = '') {
    requireZip(depth <= 512 && entries < maxEntries, 'LIMIT')
    await step(entries, bytes, offset)
    const before = await regular(p),
      dir = before.isDirectory()
    member(sourceHash, relative, dir, dir ? 0 : before.size)
    const dt = before.mtime
    const f = {
      dir,
      name: Buffer.from(key + (dir ? '/' : '')),
      size: dir ? 0 : before.size,
      compressed: 0,
      crc: 0,
      method: 0,
      offset,
      time: (dt.getHours() << 11) | (dt.getMinutes() << 5) | (dt.getSeconds() >> 1),
      date:
        ((Math.min(2107, Math.max(1980, dt.getFullYear())) - 1980) << 9) | ((dt.getMonth() + 1) << 5) | dt.getDate(),
    }
    requireZip(f.name.length <= 32768, 'NAME')
    if (dir) await put(header(f, false))
    else {
      const file = await fs.open(p, readonly)
      try {
        changed(before, await file.stat())
        if (f.size <= block) {
          const data = await read(file, 0, f.size)
          sourceHash.update(data)
          f.crc = crc32(data)
          const z = f.size > 32 && !precompressed.test(key) ? deflateRawSync(data, { level: 1 }) : data
          f.method = z.length < f.size ? 8 : 0
          const payload = f.method ? z : data
          f.compressed = payload.length
          await put(combine(header(f, false), payload))
          bytes += data.length
        } else {
          f.method = precompressed.test(key) ? 0 : 8
          offset += header(f, false).length
          async function* input() {
            for (let at = 0; at < f.size; at += block) {
              const data = await read(file, at, Math.min(block, f.size - at))
              sourceHash.update(data)
              f.crc = crc32(data, f.crc)
              bytes += data.length
              await step(entries, bytes, offset)
              yield data
            }
          }
          const save = async (chunks) => {
            for await (const chunk of chunks) {
              await put(chunk)
              f.compressed += chunk.length
            }
          }
          if (f.method) await pipeline(input(), createDeflateRaw({ level: 1, chunkSize: block }), save)
          else await save(input())
          await write(zip, header(f, false), f.offset)
        }
        changed(before, await file.stat())
      } finally {
        await file.close()
      }
    }
    const record = header(f, true)
    centralSize += record.length
    requireZip(centralSize <= 192 * 1024 * 1024, 'LIMIT')
    records.push(record)
    entries++
    if (dir) {
      for (const name of await children(p))
        await visit(path.join(p, name), key + '/' + name, depth + 1, relative + '/' + name)
    }
    changed(before, await regular(p))
  }
  try {
    await visit(source, component(path.basename(source)), 0)
    const start = offset
    for (let i = 0; i < records.length; i += 512) {
      await step(entries, bytes, offset)
      await put(Buffer.concat(records.slice(i, i + 512)))
    }
    await put(zipTrailer(entries, start, centralSize))
    await zip.close()
    const { hash: zipHash } = await proof({ source: output, staged: true }, () => step(entries, bytes, offset))
    return { entries, bytes, size: offset, start, sourceHash: sourceHash.digest('hex'), zipHash }
  } catch (e) {
    await zip.close().catch(() => {})
    await fs.unlink(output).catch(() => {})
    throw e
  }
}

// Only the private, freshly generated ZIP profile above is accepted here.
// No external zip is extracted and no member can create links or permissions.
async function unpack(job, step) {
  const { source, output, expected } = job
  const { size, entries, start, bytes } = expected
  requireZip(
    Number.isSafeInteger(entries) &&
      entries > 0 &&
      entries <= maxEntries &&
      wide(bytes) === bytes &&
      wide(size) === size &&
      wide(start) === start &&
      start < size,
  )
  const archive = await fs.open(source, readonly)
  let offset = 0,
    done = 0,
    created = false
  const directories = new Set()
  try {
    const stat = await archive.stat()
    requireZip(stat.isFile() && stat.size === size, 'CHECKSUM')
    const hash = createHash('sha256')
    for (let at = 0; at < size; at += block) {
      await step(0, 0, at, 'checking')
      hash.update(await read(archive, at, Math.min(block, size - at)))
    }
    requireZip(hash.digest('hex') === job.digest, 'CHECKSUM')
    if (job.verifyOnly) return { size, entries, bytes, start }
    for (let i = 0; i < entries; i++) {
      await step(i, done, offset, 'extracting')
      const h = await read(archive, offset, 30)
      const method = h.readUInt16LE(8),
        crc = h.readUInt32LE(14),
        length = h.readUInt16LE(26),
        extra = h.readUInt16LE(28)
      requireZip(
        h.readUInt32LE() === 0x04034b50 &&
          h.readUInt16LE(6) === 0x800 &&
          [0, 8].includes(method) &&
          length &&
          length <= 32768,
      )
      let compressed = h.readUInt32LE(18),
        raw = h.readUInt32LE(22)
      const tail = await read(archive, offset + 30, length + extra)
      if (extra) {
        requireZip(
          extra === 20 &&
            tail.readUInt16LE(length) === 1 &&
            tail.readUInt16LE(length + 2) === 16 &&
            raw === max32 &&
            compressed === max32,
        )
        raw = wide(tail.readBigUInt64LE(length + 4))
        compressed = wide(tail.readBigUInt64LE(length + 12))
      }
      offset += 30 + length + extra
      requireZip(offset + compressed <= start && done + raw <= bytes && (method === 8 || raw === compressed))
      const name = utf8.decode(tail.subarray(0, length)),
        dir = name.endsWith('/')
      const pieces = (dir ? name.slice(0, -1) : name).split('/').map(component)
      requireZip(pieces.shift() === job.root && pieces.length <= 512, 'PATH')
      if (i === 0) requireZip(!pieces.length && dir === job.directory, 'PATH')
      else requireZip(pieces.length && directories.has(pieces.slice(0, -1).join('/')), 'PATH')
      const dest = path.join(output, ...pieces)
      requireZip(dest === output || dest.startsWith(output + path.sep), 'PATH')
      if (dir) {
        requireZip(!raw && !compressed && !crc)
        await fs.mkdir(dest, { mode: 0o700 })
        created = true
        directories.add(pieces.join('/'))
      } else {
        const out = await fs.open(dest, 'wx', 0o600)
        created = true
        try {
          let check = 0,
            written = 0
          async function consume(data) {
            requireZip(written + data.length <= raw)
            check = crc32(data, check)
            await write(out, data, written)
            written += data.length
            done += data.length
            await step(i, done, offset, 'extracting')
          }
          if (method === 0) {
            for (let k = 0; k < raw; k += block)
              await consume(await read(archive, offset + k, Math.min(block, raw - k)))
          } else if (raw <= block && compressed <= block) {
            await consume(
              inflateRawSync(await read(archive, offset, compressed), { maxOutputLength: Math.max(raw, 1) }),
            )
          } else {
            async function* input() {
              for (let k = 0; k < compressed; k += block)
                yield await read(archive, offset + k, Math.min(block, compressed - k))
            }
            await pipeline(input(), createInflateRaw({ chunkSize: block }), async (chunks) => {
              for await (const chunk of chunks) await consume(chunk)
            })
          }
          requireZip(written === raw && check === crc, 'CHECKSUM')
        } finally {
          await out.close()
        }
      }
      offset += compressed
    }
    requireZip(done === bytes && offset === start, 'CHECKSUM')
    changed(stat, await archive.stat())
    return { size, entries, bytes, start }
  } catch (e) {
    // This path was exclusively created by this worker, and never published.
    if (created) await fs.rm(output, { recursive: true, force: true }).catch(() => {})
    throw e
  } finally {
    await archive.close()
  }
}

export async function zipWorker(job, step = async () => {}) {
  await safeParent(job.source)
  if (job.op === 'proof') return proof(job, step)
  await safeParent(job.output)
  requireZip(/^\.dsh-[0-9a-f-]{36}\.part$/.test(path.basename(job.output)), 'PATH')
  requireZip(job.source !== job.output && !job.output.startsWith(job.source + path.sep), 'PATH')
  await regular(job.source)
  if (job.op === 'pack') return pack(job, step)
  requireZip(job.op === 'unpack' && /^\.dsh-[0-9a-f-]{36}\.part$/.test(path.basename(job.source)), 'PATH')
  return unpack(job, step)
}
