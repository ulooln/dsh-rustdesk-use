import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, open, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { constants } from 'node:fs'

export const MAX_FILE = 64 * 1024 * 1024
const MAX_HEADER = 512 * 1024
const reserved = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i

export function identifier(s) {
  if (typeof s !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,47}$/.test(s) || reserved.test(s))
    throw new Error('Invalid target or workspace. Use lowercase letters, digits, "-" and "_".')
  return s
}

export function partsOf(path) {
  if (typeof path !== 'string' || path.length > 320) throw new Error('Invalid file path')
  const parts = path.split('/')
  for (const part of parts) {
    if (!part || /[\x00-\x1f<>:"\\|?*]/.test(part) || /[. ]$/.test(part) || reserved.test(part))
      throw new Error('Use a relative file path with / and no dot segments or Windows device names')
  }
  return parts
}

// The base directory is set by the machine owner. Do not follow child symlinks or junctions.
export async function directory(base, parts, create) {
  let dir = await realpath(base)
  if (!(await lstat(dir)).isDirectory()) throw new Error('Invalid base directory')
  for (const part of parts) {
    dir = join(dir, part)
    if (create) {
      try { await mkdir(dir, { mode: 0o700 }) }
      catch (err) { if (err.code !== 'EEXIST') throw err }
    }
    if (!(await lstat(dir)).isDirectory()) throw new Error('Directory link or invalid directory')
  }
  return dir
}

async function filePath(base, path, create) {
  const parts = partsOf(path)
  const file = parts.pop()
  return join(await directory(base, parts, create), file)
}

export async function loadFile(base, path) {
  const file = await filePath(base, path, false)
  if (!(await lstat(file)).isFile()) throw new Error('Only regular files can be transferred')
  const fd = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const info = await fd.stat()
    if (!info.isFile() || info.nlink !== 1 || info.size > MAX_FILE) throw new Error('Linked file or file over 64 MiB')
    const data = Buffer.alloc(info.size)
    let n = 0
    while (n < data.length) {
      const { bytesRead } = await fd.read(data, n, data.length - n, n)
      if (!bytesRead) throw new Error('File changed during transfer')
      n += bytesRead
    }
    return data
  } finally { await fd.close() }
}

export async function saveFile(base, path, data, replace = false) {
  if (data.length > MAX_FILE) throw new Error('File over 64 MiB')
  const file = await filePath(base, path, true)
  if (!replace) {
    await writeFile(file, data, { flag: 'wx', mode: 0o600 })
    return
  }
  // Only explicit pushes can replace an existing remote file. Never write through a link.
  const tmp = file + '.' + randomUUID() + '.part'
  await writeFile(tmp, data, { flag: 'wx', mode: 0o600 })
  try { await rename(tmp, file) }
  catch (err) { await unlink(tmp).catch(() => {}); throw err }
}

export const sha256 = data => createHash('sha256').update(data).digest('hex')

// A single request/response per SSH session. Binary files never pass through a shell or the LLM.
export function encode(meta, data = Buffer.alloc(0)) {
  const header = Buffer.from(JSON.stringify({ ...meta, v: 1, bytes: data.length, sha256: sha256(data) }) + '\n')
  if (header.length > MAX_HEADER || data.length > MAX_FILE) throw new Error('Packet too large')
  return Buffer.concat([header, data])
}

export async function receive(stream) {
  const chunks = []
  let total = 0
  for await (const chunk of stream) {
    total += chunk.length
    if (total > MAX_HEADER + MAX_FILE) throw new Error('Packet too large')
    chunks.push(chunk)
  }
  const buf = Buffer.concat(chunks, total)
  const end = buf.indexOf(10)
  if (end < 0 || end >= MAX_HEADER) throw new Error('Missing VM response header')
  const meta = JSON.parse(buf.toString('utf8', 0, end))
  const data = buf.subarray(end + 1)
  if (meta.v !== 1 || data.length > MAX_FILE || meta.bytes !== data.length || meta.sha256 !== sha256(data))
    throw new Error('Invalid version, file length or SHA-256')
  return { meta, data }
}
