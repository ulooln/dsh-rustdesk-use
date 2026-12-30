import * as fs from 'node:fs/promises'
import { constants } from 'node:fs'
import path, { win32 } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { homedir } from 'node:os'

const fail = (message) => {
  throw new Error(message)
}
const stamp = (f) => [f.dir ? 1 : 0, f.size, f.time, f.identity ?? ''].join('-')
const storedName = /^dsh-[0-9a-f-]{36}$/
const partial = /^\.dsh-[0-9a-f-]{36}\.part$/i
const digest = (text) => createHash('sha256').update(text).digest('hex')
export const localFiles = {
  paths: path,
  home: async () => homedir(),
  async stat(p) {
    const s = await fs.lstat(p, { bigint: true })
    return {
      size: Number(s.size),
      time: Number(s.mtimeMs),
      dir: s.isDirectory(),
      blocked: !s.isFile() && !s.isDirectory(),
      identity: s.dev + '-' + s.ino + '-' + s.mtimeNs,
    }
  },
  // Traversal consumes one page at a time. The panel's display bound does
  // not apply to a directory being copied from its parent.
  async *batches(p) {
    const page = async (names) => {
      const result = []
      await Promise.all(
        names.map(async (bytes) => {
          const name = bytes.toString()
          if (!Buffer.from(name).equals(bytes)) fail('有无法按 UTF-8 读取的文件名。')
          try {
            result.push({ name, ...(await this.stat(path.join(p, name))) })
          } catch (err) {
            result.push({ name, blocked: true })
          }
        }),
      )
      return result
    }
    const batch = []
    for await (const item of await fs.opendir(p, { encoding: 'buffer', bufferSize: 128 })) {
      batch.push(item.name)
      if (batch.length === 32) yield await page(batch.splice(0))
    }
    if (batch.length) yield await page(batch)
  },
  async list(p) {
    const result = []
    for await (const batch of this.batches(p)) {
      result.push(...batch)
      if (result.length > 100000) fail('此目录超过 100,000 项。可从上级目录选择整个文件夹传输。')
    }
    return result
  },
  async open(p, write) {
    const h = await fs.open(
      p,
      (write === 'resume'
        ? constants.O_WRONLY
        : write
          ? constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL
          : constants.O_RDONLY) | (constants.O_NOFOLLOW || 0),
      0o600,
    )
    if (write === 'resume') {
      try {
        const stat = await h.stat()
        if (!stat.isFile() || stat.nlink !== 1) fail('续传暂存文件类型异常。')
      } catch (e) {
        await h.close()
        throw e
      }
    }
    return {
      async read(offset, n) {
        const b = Buffer.alloc(n)
        for (let at = 0; at < n; ) {
          const { bytesRead } = await h.read(b, at, n - at, offset + at)
          if (!bytesRead) fail('源文件长度已变化。')
          at += bytesRead
        }
        return b
      },
      async write(offset, b) {
        for (let at = 0; at < b.length; ) {
          const { bytesWritten } = await h.write(b, at, b.length - at, offset + at)
          if (!bytesWritten) fail('写入失败，请检查磁盘空间。')
          at += bytesWritten
        }
      },
      close: () => h.close(),
    }
  },
  mkdir: (p) => fs.mkdir(p, { mode: 0o700 }),
  async rename(a, b, dir) {
    if (dir) return fs.rename(a, b)
    // link() fails atomically if a competing writer created the destination.
    await fs.link(a, b)
    await fs.unlink(a)
  },
  remove: (p, dir) => (dir ? fs.rmdir(p) : fs.unlink(p)),
}

export function fileStore(io, home, { trash } = {}) {
  const paths = io.paths,
    windows = paths === win32
  const key = (s) => (windows ? s.toLowerCase() : s)
  const bin = trash || paths.join(home, '.dsh-file-trash')
  const info = paths.join(bin, 'info'),
    files = paths.join(bin, 'files')
  const inside = (a, b) => {
    const rel = paths.relative(a, b)
    return !rel || (!paths.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + paths.sep))
  }
  function name(v) {
    if (
      typeof v !== 'string' ||
      !v ||
      v === '.' ||
      v === '..' ||
      v.length > 255 ||
      /[/\\\0-\x1f]/.test(v) ||
      !v.isWellFormed() ||
      partial.test(v) ||
      (windows && (/[<>:"|?*]|[. ]$/.test(v) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(v)))
    )
      fail('名称或路径无效，不能包含路径分隔符、保留名或特殊字符。')
    return v
  }
  function normalize(value) {
    if (
      typeof value !== 'string' ||
      value.length > 4096 ||
      !(windows ? /^[a-z]:[\\/]/i.test(value) : value.startsWith('/'))
    )
      fail('请输入本机绝对路径。Windows 路径请包含盘符。')
    const p = windows ? value.replaceAll('/', '\\') : value
    const root = paths.parse(p).root
    const parts = p.slice(root.length).split(paths.sep).filter(Boolean)
    parts.forEach(name)
    const normalized = paths.join(root, ...parts)
    if (inside(bin, normalized)) fail('请使用面板的回收站入口。')
    return normalized
  }
  async function stat(p) {
    const f = await io.stat(p)
    if (f.blocked) fail('不支持符号链接、重解析点及特殊文件。')
    return f
  }
  async function lookup(p) {
    try {
      return await stat(p)
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
    }
  }
  async function directory(p, create = false) {
    const root = paths.parse(p).root
    let at = root
    for (const part of p.slice(root.length).split(paths.sep).filter(Boolean)) {
      at = paths.join(at, part)
      const d = await lookup(at)
      if (!d && create) {
        try {
          await io.mkdir(at)
        } catch (e) {
          if (!(await stat(at)).dir) throw e
        }
      } else if (!d?.dir) fail('文件夹不存在、无权访问或路径已变化。')
    }
    return p
  }
  async function free(p) {
    if (await lookup(p)) fail('目标已存在同名项目，请刷新或保留两份。')
  }
  function entry(parent, f) {
    const p = paths.join(parent, name(f.name))
    if (inside(bin, p)) return
    if (f.blocked) return { name: f.name, blocked: true, size: 0, time: 0 }
    const { dir, time, size } = f
    return { name: f.name, dir, time, size, version: digest(p + '\0' + stamp(f)) }
  }
  async function list(raw) {
    const p = await directory(normalize(raw))
    const entries = []
    let skipped = 0
    for (const f of await io.list(p)) {
      if (partial.test(f.name)) continue
      try {
        const item = entry(p, f)
        if (item) entries.push(item)
      } catch {
        skipped++
      }
    }
    return { path: p, entries, skipped }
  }
  async function selected(base, item) {
    const p = paths.join(base, name(item.name))
    if (inside(p, bin)) fail('不能移动回收站或它的上级目录。')
    const f = await stat(p)
    if (!item.version || entry(base, { ...f, name: item.name })?.version !== item.version)
      fail('源项目已变化，请刷新后重新选择。')
    return { p, ...f }
  }
  async function move(a, b, dir) {
    await free(b)
    await io.rename(a, b, dir)
  }
  // Only same-volume renames enter this machine's trash. A failed or
  // ambiguous rename never falls through to a permanent delete.
  function record(id) {
    if (!storedName.test(id)) fail('回收站编号无效。')
    return { blob: paths.join(files, id), meta: paths.join(info, id + '.trashinfo') }
  }
  async function recycle(base, item) {
    await directory(info, true)
    await directory(files, true)
    await directory(base)
    const { p, dir } = await selected(base, item)
    const id = 'dsh-' + randomUUID()
    const { meta, blob } = record(id)
    const now = new Date()
    const date = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 19)
    const data = Buffer.from(
      '[Trash Info]\nPath=' + encodeURIComponent(p).replaceAll('%2F', '/') + '\nDeletionDate=' + date + '\n',
    )
    const h = await io.open(meta, true)
    try {
      await h.write(0, data)
    } finally {
      await h.close()
    }
    await selected(base, item)
    await move(p, blob, dir)
    return id
  }
  async function receipt(id) {
    const { meta, blob } = record(id)
    const m = await stat(meta)
    if (m.dir || m.size > 32768) fail('无效的还原记录。')
    const h = await io.open(meta, false)
    let p
    try {
      const text = (await h.read(0, m.size)).toString()
      p = normalize(decodeURIComponent(/^Path=(.+)$/m.exec(text)?.[1] || ''))
    } finally {
      await h.close()
    }
    const f = await stat(blob)
    return {
      name: name(paths.basename(p)),
      original: p,
      dir: f.dir,
      size: f.size,
      time: m.time,
      trashId: id,
      version: digest(id + '\0' + p + '\0' + stamp(f)),
    }
  }
  async function recycled() {
    const entries = []
    if (!(await lookup(bin))) return { entries }
    await directory(bin)
    if (!(await lookup(info)) || !(await lookup(files))) return { entries }
    await directory(info)
    await directory(files)
    const ids = (await io.list(files)).map((f) => f.name).filter((id) => storedName.test(id))
    let skipped = 0
    for (let at = 0; at < ids.length; at += 8) {
      await Promise.all(
        ids.slice(at, at + 8).map(async (id) => {
          try {
            entries.push(await receipt(id))
          } catch {
            skipped++
          }
        }),
      )
    }
    return { entries, skipped }
  }
  async function restore(item) {
    await directory(info)
    await directory(files)
    const { blob, meta } = record(item.trashId)
    const r = await receipt(item.trashId)
    if (!item.version || item.version !== r.version) fail('回收站记录已变化，请刷新。')
    await directory(paths.dirname(r.original))
    await move(blob, r.original, r.dir)
    await io.remove(meta, false).catch(() => {})
  }
  return {
    io,
    paths,
    windows,
    key,
    name,
    bin,
    inside,
    normalize,
    stat,
    directory,
    free,
    list,
    selected,
    move,
    recycle,
    recycled,
    restore,
    stamp,
    lookup,
  }
}
