import { createHash, randomUUID } from 'node:crypto'
import { mkdir, lstat, open, readFile, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'

// Only the operator panel can create jobs. Never deserialize IO handles,
// commands, credentials, output paths inside staging trees or UI tickets.
const validId = (x) => typeof x === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(x)
const digest = (x) => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x)
const count = (x) => Number.isSafeInteger(x) && x >= 0
function check(ok) {
  if (!ok) throw new Error('续传记录损坏，已停止恢复，未修改源文件或目标文件。')
}

export function transferScope(workspace, link, homes) {
  const { name, user, rustdeskId, server, identityFile } = link.target
  const identity = [
    workspace.id,
    workspace.path,
    link.project,
    name,
    user,
    rustdeskId,
    server,
    identityFile,
    link.machine.hostname,
    link.runner?.tokenStamp?.split(' ')[0],
    homes,
  ]
  return createHash('sha256').update(JSON.stringify(identity)).digest('hex')
}

export const newParts = () => ({ receive: randomUUID(), packed: randomUUID(), extract: randomUUID() })
export function partPaths(j, stores) {
  const src = stores[j.from],
    dst = stores[j.to]
  const part = (s, p, id) => {
    check(validId(id))
    return s.paths.join(p, '.dsh-' + id + '.part')
  }
  return {
    receive: part(dst, j.dst, j.parts.receive),
    packed: part(src, j.from === j.to ? j.dst : src.archiveDir || j.parent, j.parts.packed),
    extract: part(dst, j.dst, j.parts.extract),
  }
}

const fields = [
  'id',
  'from',
  'to',
  'parent',
  'dst',
  'name',
  'item',
  'move',
  'archive',
  'parts',
  'bytes',
  'total',
  'rawBytes',
  'packedBytes',
  'kit',
  'cursor',
  'resumeLog',
  'entries',
  'processed',
  'hasData',
  'hasPack',
  'hasExtract',
  'discard',
]
function record(j) {
  return Object.fromEntries(fields.map((key) => [key, j[key]]))
}
function restore(data, stores) {
  const j = record(data)
  const { item, from, to, archive, move, kit, cursor } = j
  check(validId(j.id) && [0, 1].includes(from) && [0, 1].includes(to) && typeof move === 'boolean')
  check(archive === null || (!move && (archive === 'zip' || (archive === 'unpack' && from !== to))))
  check(item && digest(item.version) && typeof item.dir === 'boolean' && count(j.bytes) && count(j.total))
  const src = stores[from],
    dst = stores[to]
  check(src.normalize(j.parent) === j.parent && dst.normalize(j.dst) === j.dst)
  src.name(item.name)
  dst.name(j.name)
  check(!dst.inside(dst.bin, dst.paths.join(j.dst, j.name)))
  check(!src.inside(src.paths.join(j.parent, item.name), src.bin))
  check(archive !== 'zip' || /\.zip$/i.test(j.name))
  partPaths(j, stores)
  for (const flag of ['hasPack', 'hasData', 'hasExtract', 'discard'])
    check(j[flag] === undefined || typeof j[flag] === 'boolean')
  check(!j.hasPack || (archive && kit))
  check(!j.hasExtract || archive === 'unpack')
  if (kit)
    check(
      archive &&
        j.hasPack &&
        count(kit.size) &&
        count(kit.start) &&
        kit.start < kit.size &&
        count(kit.bytes) &&
        count(kit.entries) &&
        kit.entries > 0 &&
        kit.entries <= 1000000 &&
        digest(kit.sourceHash) &&
        digest(kit.zipHash),
    )
  if (cursor)
    check(
      (cursor.stamp == null || typeof cursor.stamp === 'string') &&
        digest(cursor.key) &&
        count(cursor.offset) &&
        (digest(cursor.prefix) || digest(cursor.full)),
    )
  if (j.resumeLog !== undefined)
    check(
      Array.isArray(j.resumeLog) &&
        j.resumeLog.length <= 12 &&
        j.resumeLog.every((line) => typeof line === 'string' && line.length <= 180),
    )
  return { ...j, state: 'waiting', paused: true, restored: true }
}

// Serialize replacement of one private file per binding. A new panel waits
// for the previous worker to release open handles before reading the queue.
const writers = new Map()
export async function openJournal(home, scope, stores, signal) {
  check(digest(scope))
  const folder = join(home, 'file-transfers')
  const file = join(folder, scope + '.json')
  while (writers.has(file)) {
    const old = writers.get(file)
    if (!old.signal.aborted) throw new Error('此连接的文件队列仍在使用中。')
    await old.closed
  }
  signal.throwIfAborted()
  let release
  const closed = new Promise((resolve) => {
    release = resolve
  })
  writers.set(file, { signal, closed })
  let tail = Promise.resolve()
  const close = async () => {
    await tail
    if (writers.get(file)?.closed === closed) writers.delete(file)
    release()
  }
  try {
    await mkdir(folder, { recursive: true, mode: 0o700 })
    check((await lstat(folder)).isDirectory())
    let jobs = []
    const stat = await lstat(file).catch((e) => {
      if (e.code !== 'ENOENT') throw e
    })
    if (stat) {
      check(stat.isFile() && stat.nlink === 1 && stat.size <= 32 * 1024 * 1024)
      const data = JSON.parse(await readFile(file, 'utf8'))
      check(data.format === 1 && data.scope === scope && Array.isArray(data.jobs) && data.jobs.length <= 500)
      jobs = data.jobs.map((j) => restore(j, stores))
      check(new Set(jobs.map((j) => j.id)).size === jobs.length)
    }
    signal.throwIfAborted()
    const save = (list) => {
      const rows = list.filter((j) => !j.published && !['cancelled', 'done', 'failed'].includes(j.state)).map(record)
      const body = JSON.stringify({ format: 1, scope, jobs: rows })
      const persist = async () => {
        if (!rows.length)
          return unlink(file).catch((e) => {
            if (e.code !== 'ENOENT') throw e
          })
        const tmp = join(folder, randomUUID() + '.tmp')
        const handle = await open(tmp, 'wx', 0o600)
        try {
          try {
            await handle.writeFile(body)
            await handle.sync()
          } finally {
            await handle.close()
          }
          await rename(tmp, file)
        } catch (e) {
          await unlink(tmp).catch(() => {})
          throw e
        }
      }
      const op = tail.then(persist)
      tail = op.catch(() => {})
      return op
    }
    return { jobs, save, close }
  } catch (e) {
    await close()
    throw e
  }
}
