import { createHash, randomUUID } from 'node:crypto'
import { hostname, userInfo } from 'node:os'
import path from 'node:path'
import { readFile } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { archiveStep, temporary, windowsZip } from './file-archive.mjs'
import { sftpFiles } from './sftp-files.mjs'
import { fileStore, localFiles } from './file-store.mjs'

const CHUNK = 32768,
  WINDOW = 16
const reject = (message) => {
  throw new Error(message)
}
const terminal = (j) => ['done', 'failed', 'cancelled'].includes(j.state)
const cancelled = () => reject('已取消，源文件已保留。')
const safeError = (e) =>
  ({
    ENOSPC: '磁盘空间不足。',
    ENOENT: '文件或目录不存在，请刷新。',
    EPERM: '权限不足或文件被占用。',
    EACCES: '当前账户无权访问。',
    EEXIST: '文件或目录已存在。',
    EXDEV: '无法跨磁盘移入回收站，请手动处理。源文件已保留。',
    ENOTDIR: '请检查目录路径。',
    EBUSY: '文件正在使用中。',
    ELOOP: '不能跟随链接。',
  })[e.code] || (e.code && e.code !== 'SFTP' ? '文件操作失败，请刷新后核对。' : e.message)

// Await all in-flight requests before closing either handle, including when
// one block failed. Read replies and acknowledgments need not arrive in order.
async function batch(items, fn) {
  const replies = await Promise.allSettled(items.map(fn))
  const error = replies.find((x) => x.status === 'rejected')
  if (error) throw error.reason
  return replies.map((x) => x.value)
}
async function stream(src, p, n, j, checkpoint, dst, tmp) {
  const input = await src.io.open(p, false)
  const hash = createHash('sha256')
  let output
  try {
    if (dst) {
      output = await dst.io.open(tmp, true)
      j.owned.push({ p: tmp, dir: false })
    }
    for (let at = 0; at < n; at += WINDOW * CHUNK) {
      await checkpoint()
      const offsets = []
      for (let k = 0; k < WINDOW && at + CHUNK * k < n; k++) offsets.push(at + CHUNK * k)
      const data = await batch(offsets, (offset) => input.read(offset, Math.min(n - offset, CHUNK)))
      if (j.move || j.archive) for (const bytes of data) hash.update(bytes)
      if (output)
        await batch(data, async (bytes, k) => {
          await output.write(offsets[k], bytes)
          j.bytes += bytes.length
        })
    }
    return hash.digest('hex')
  } finally {
    try {
      await input.close()
    } finally {
      if (output) await output.close()
    }
  }
}

// The source walks its own disk once. The cross-host path always sees a
// single regular file, even for a directory containing hundreds of thousands
// of files. The user may also keep the standard ZIP on either endpoint.
async function compressed(j, src, dst, source, final, checkpoint) {
  const here = j.from === j.to
  const base = here ? j.dst : src.archiveDir || j.parent
  const packed = temporary(src, base)
  const received = temporary(dst, j.dst)
  const stage = temporary(dst, j.dst)
  const restore = j.archive === 'unpack'
  let owned = false,
    unpacked = false
  try {
    const result = await archiveStep(src, { op: 'pack', source: source.p, output: packed }, j, checkpoint)
    owned = true
    j.entries = result.entries
    j.rawBytes = result.bytes
    j.packedBytes = j.total = result.size
    await checkpoint()
    const file = await src.stat(packed)
    if (file.dir || file.size !== result.size) reject('源 ZIP 的长度已变化。')
    await src.selected(j.parent, j.item)
    if (here) {
      await checkpoint()
      await dst.move(packed, final, false)
      owned = false
      j.bytes = j.total
    } else {
      j.state = 'running'
      const digest = await stream(src, packed, result.size, j, checkpoint, dst, received)
      await checkpoint()
      if ((await dst.stat(received)).size !== result.size) reject('目标 ZIP 的长度不匹配。')
      await dst.free(final)
      await archiveStep(
        dst,
        {
          op: 'unpack',
          source: received,
          output: stage,
          expected: result,
          digest,
          root: j.item.name,
          directory: source.dir,
          verifyOnly: !restore,
        },
        j,
        checkpoint,
      )
      unpacked = restore
      await checkpoint()
      await dst.directory(j.dst)
      await dst.move(restore ? stage : received, final, restore && source.dir)
      if (!restore) j.owned.length = 0
      unpacked = false
    }
    j.published = true
  } finally {
    if (owned)
      await src.io.remove(packed, false).catch(() => {
        j.partial = packed
      })
    if (unpacked) j.partial = stage
    if (j.owned.length)
      await dst.io.remove(received, false).catch(() => {
        j.partial = received
      })
    j.owned.length = 0
  }
}

async function run(j, stores, signal) {
  const src = stores[j.from],
    dst = stores[j.to]
  const checkpoint = async () => {
    signal.throwIfAborted()
    if (j.cancel) cancelled()
    while (j.paused && !j.cancel) await sleep(140, undefined, { signal })
    if (j.cancel) cancelled()
  }
  const check = async (f) => {
    if (src.stamp(await src.stat(f.p)) !== src.stamp(f)) reject('源项目在传输期间发生变化。')
  }
  // Consume READDIR attributes directly. Keep the revalidation plan only for
  // moves, and release each directory handle before descending into children.
  const plan = []
  const pages = (p) => src.io.batches?.(p) ?? [src.io.list(p)]
  async function* walk(f, relative, depth) {
    await checkpoint()
    if (depth > 512) reject('目录超过 512 层，请分段传输。')
    const step = { ...f, relative }
    if (j.move) plan.push(step)
    j.entries++
    if (!f.dir) j.total += f.size
    yield step
    if (!f.dir) return
    step.count = 0
    const seen = new Set(),
      dirs = []
    for await (const batch of pages(f.p)) {
      await checkpoint()
      for (const child of batch) {
        const name = src.name(child.name)
        dst.name(name)
        if (child.blocked || seen.has(dst.key(name))) reject('目录中有链接、特殊文件或目标系统无法区分的同名文件。')
        seen.add(dst.key(name))
        step.count++
        const next = { ...child, p: src.paths.join(f.p, name) }
        if (child.dir) dirs.push(next)
        else yield* walk(next, dst.paths.join(relative, name), depth + 1)
      }
    }
    for (const child of dirs) yield* walk(child, dst.paths.join(relative, child.name), depth + 1)
  }
  async function count(p) {
    let n = 0
    for await (const parts of pages(p)) {
      await checkpoint()
      n += parts.length
    }
    return n
  }
  await checkpoint()
  j.state = 'preparing'
  await src.directory(j.parent)
  await dst.directory(j.dst)
  const source = await src.selected(j.parent, j.item)
  const final = dst.paths.join(j.dst, j.name)
  if (src === dst && src.inside(source.p, final)) reject('不能将文件夹放入自身。')
  await dst.free(final)
  await checkpoint()
  if (j.archive) return compressed(j, src, dst, source, final, checkpoint)
  if (src === dst && j.move) {
    await checkpoint()
    await src.move(source.p, final, source.dir)
    return
  }
  j.discovering = source.dir
  const staging = dst.paths.join(j.dst, '.dsh-' + randomUUID() + '.part')
  j.state = 'running'
  try {
    for await (const f of walk(source, '', 0)) {
      j.current = f.relative || j.name
      await check(f)
      const tmp = f.relative ? dst.paths.join(staging, f.relative) : staging
      if (f.dir) {
        await dst.io.mkdir(tmp)
        j.owned.push({ p: tmp, dir: true })
      } else {
        f.digest = await stream(src, f.p, f.size, j, checkpoint, dst, tmp)
        if ((await dst.stat(tmp)).size !== f.size) reject('写入长度不匹配。')
        await check(f)
      }
      j.processed++
    }
    j.discovering = false
    if (j.move) {
      j.state = 'verifying'
      for (const f of plan) {
        await checkpoint()
        if (f.dir) continue
        const tmp = f.relative ? dst.paths.join(staging, f.relative) : staging
        if ((await stream(dst, tmp, f.size, j, checkpoint)) !== f.digest) reject('目标文件 SHA-256 校验失败。')
      }
    }
    await dst.directory(j.dst)
    await checkpoint()
    await dst.move(staging, final, source.dir)
    j.owned.length = 0
    j.published = true
    if (j.move) {
      // Recheck the tree *after* publish. Never remove a source that changed,
      // acquired an extra child, or lost its destination while in flight.
      for (const f of plan) {
        await checkpoint()
        await check(f)
        const p = f.relative ? dst.paths.join(final, f.relative) : final
        const written = await dst.stat(p)
        if (written.dir !== f.dir || (!f.dir && written.size !== f.size) || (f.dir && (await count(f.p)) !== f.count))
          reject('项目在校验期间已变化。')
      }
      await checkpoint()
      j.state = 'recycling'
      await src.recycle(j.parent, j.item)
    }
  } finally {
    // Only our own random paths. Never recursively remove an unknown tree.
    for (const f of j.owned.reverse()) {
      try {
        await dst.io.remove(f.p, f.dir)
      } catch {
        j.partial = staging
      }
    }
    j.owned.length = 0
  }
}

export function fileQueue(stores, signal, guard = () => {}) {
  const jobs = []
  let working = false,
    revision = 0
  const view = () => ({
    revision,
    jobs: jobs.map((j) => ({
      id: j.id,
      name: j.name,
      from: j.from,
      to: j.to,
      parent: j.parent,
      dst: j.dst,
      move: j.move,
      bytes: j.bytes,
      entries: j.entries,
      processed: j.processed,
      current: j.current,
      discovering: j.discovering,
      total: j.total,
      dir: j.archive === 'zip' ? false : j.item.dir,
      archive: j.archive,
      rawBytes: j.rawBytes,
      packedBytes: j.packedBytes,
      checkedBytes: j.checkedBytes,
      extractedBytes: j.extractedBytes,
      state: j.state,
      paused: j.paused,
      done: terminal(j),
      error: j.error,
      partial: j.partial,
      published: j.published,
    })),
  })
  async function pump() {
    if (working) return
    working = true
    try {
      while (!signal.aborted) {
        const j = jobs.find((x) => x.state === 'queued' && !x.paused)
        if (!j) break
        try {
          guard()
          await run(j, stores, signal)
          j.state = 'done'
          if (j.partial) j.error = '目标已完成，未能清理暂存路径 ' + j.partial
        } catch (e) {
          j.state = j.cancel ? 'cancelled' : 'failed'
          j.error =
            (j.published ? '目标已写入，请核对源文件。' : '') +
            safeError(e) +
            (j.partial ? ' 残留暂存路径 ' + j.partial : '')
        }
        j.paused = false
        revision++
      }
    } finally {
      working = false
    }
  }
  // Mutations are serialized separately from streaming and status queries.
  let chain = Promise.resolve()
  function change(task) {
    const op = chain.then(async () => {
      signal.throwIfAborted()
      guard()
      const result = await task()
      revision++
      return result
    })
    chain = op.catch(() => {})
    return op
  }
  async function request(body) {
    signal.throwIfAborted()
    guard()
    const { op, side, items, job } = body
    if (op === 'status') return view()
    if (op === 'control') {
      const cmd = body.command
      if (cmd === 'clear') {
        for (let i = jobs.length - 1; i >= 0; i--) if (terminal(jobs[i])) jobs.splice(i, 1)
      } else {
        if (!['cancel', 'resume', 'pause'].includes(cmd)) reject('未知传输操作。')
        for (const j of jobs) {
          if ((job !== j.id && job !== 'all') || terminal(j) || j.state === 'recycling') continue
          j.paused = cmd === 'pause'
          if (cmd === 'cancel') {
            j.cancel = true
            if (j.state === 'queued') j.state = 'cancelled'
          }
        }
        void pump()
      }
      return view()
    }
    if (![0, 1].includes(side)) reject('请选择本机或目标机。')
    const store = stores[side]
    if (op === 'list') return body.trash ? store.recycled() : store.list(body.path)
    if (!['mkdir', 'rename', 'recycle', 'restore', 'transfer'].includes(op)) reject('未知的文件操作。')
    if (op !== 'mkdir' && (!Array.isArray(items) || !items.length || items.length > 500))
      reject('请一次选择 1 至 500 个项目。')
    return change(async () => {
      if (op === 'restore') {
        for (const item of items) await store.restore(item)
        return {}
      }
      const base = store.normalize(body.path)
      if (op === 'mkdir') {
        await store.directory(base)
        const target = store.paths.join(base, store.name(body.name))
        if (store.inside(store.bin, target)) reject('保留的回收站路径。')
        await store.io.mkdir(target)
        return {}
      }
      if (op === 'transfer') {
        if (![0, 1].includes(body.to) || jobs.length + items.length > 500)
          reject('请先清理已结束的任务，最多保留 500 项。')
        const dst = stores[body.to],
          to = dst.normalize(body.destination)
        const archive = body.archive ?? null
        if (
          archive !== null &&
          (!['unpack', 'zip'].includes(archive) || body.move || (archive === 'unpack' && side === body.to))
        )
          reject('压缩方式无效，请使用复制。')
        const reserved = new Set()
        const next = items.map((item) => {
          const name = dst.name(item.as ?? item.name)
          if (archive === 'zip' && !/\.zip$/i.test(name)) reject('压缩包名称必须以 .zip 结尾。')
          const target = dst.paths.join(to, name)
          if (dst.inside(dst.bin, target) || reserved.has(dst.key(name))) reject('保留路径或重名任务。')
          reserved.add(dst.key(name))
          store.name(item.name)
          return {
            id: randomUUID(),
            name,
            from: side,
            to: body.to,
            parent: base,
            dst: to,
            move: body.move === true,
            archive,
            item: { name: item.name, version: item.version, dir: item.dir },
            state: 'queued',
            total: 0,
            bytes: 0,
            entries: 0,
            processed: 0,
            owned: [],
          }
        })
        jobs.push(...next)
        void pump()
        return view()
      }
      await store.directory(base)
      if (op === 'rename' && items.length !== 1) reject('重命名时请选择一项。')
      for (const item of items) {
        const source = await store.selected(base, item)
        for (const j of jobs)
          if (!terminal(j)) {
            const touches = (p) => store.inside(source.p, p) || store.inside(p, source.p)
            if (
              (side === j.from && touches(store.paths.join(j.parent, j.item.name))) ||
              (side === j.to && touches(store.paths.join(j.dst, j.name)))
            )
              reject('项目正在传输，请先完成或取消。')
          }
        if (op === 'rename') {
          const dest = store.paths.join(base, store.name(body.name))
          if (store.inside(store.bin, dest)) reject('保留的回收站路径。')
          await store.move(source.p, dest, source.dir)
        } else await store.recycle(base, item)
      }
      return {}
    })
  }
  return { request, busy: () => jobs.some((j) => !terminal(j) && !j.paused) }
}

// UI-only capability. It is never added to workspace status, tools or PTC.
// Reopening the panel in the same chat reattaches to its live queue.
export async function panelRequest({
  link,
  workspace,
  session,
  body,
  signal,
  guard,
  remoteFactory = sftpFiles,
  archiveRun,
  local = localFiles,
  localTrash,
}) {
  let desk = link.filePanel
  try {
    guard()
    if (body.action === 'fileOpen') {
      if (desk && desk.session !== session) {
        if (desk.queue?.busy() || desk.starting) reject('当前工作区有另一对话正在传输，请先回到原对话。')
        desk.close()
        desk = null
      }
      if (!desk) {
        const lifetime = new AbortController()
        const live = AbortSignal.any([link.abort.signal, lifetime.signal])
        const remote = remoteFactory(link.target, live)
        const close = () => {
          if (link.filePanel === desk) delete link.filePanel
          clearInterval(desk.timer)
          live.removeEventListener('abort', close)
          lifetime.abort()
          remote.close()
        }
        desk = link.filePanel = { close, session, ticket: randomUUID(), last: Date.now() }
        live.addEventListener('abort', close, { once: true })
        desk.timer = setInterval(() => {
          if (Date.now() - desk.last > 10 * 60 * 1000 && !desk.queue?.busy()) close()
        }, 60000)
        desk.timer.unref()
        desk.starting = (async () => {
          const [remoteHome, localHome] = await Promise.all([remote.home(), local.home()])
          const dataHome = process.env.XDG_DATA_HOME
          const trash =
            localTrash ??
            (local.paths === path.posix
              ? path.join(
                  dataHome && path.isAbsolute(dataHome) ? dataHome : path.join(localHome, '.local', 'share'),
                  'Trash',
                )
              : undefined)
          const stores = [fileStore(local, localHome, { trash }), fileStore(remote, remoteHome)]
          const start = [workspace.path, link.machine.root],
            homes = [localHome, remoteHome]
          desk.meta = stores.map((store, i) => ({
            start: start[i] || homes[i],
            home: homes[i],
            windows: store.windows,
            account: i ? link.target.user + '@' + link.machine.hostname : userInfo().username + '@' + hostname(),
            os: i
              ? 'Windows'
              : process.platform === 'win32'
                ? 'Windows'
                : process.platform === 'darwin'
                  ? 'macOS'
                  : 'Linux',
            bin: i || !trash ? '账户专用回收站' : '系统废纸篓中的 DSH 项目',
          }))
          stores[0].archiveDir = localHome
          stores[1].archiveDir = remoteHome
          stores[1].archive = windowsZip(link.target, link.runner, remote, live, archiveRun)
          desk.queue = fileQueue(stores, live, guard)
        })()
      }
      try {
        await desk.starting
      } catch (e) {
        desk.close()
        throw e
      }
      delete desk.starting
      const page = await readFile(new URL('./file-manager.html', import.meta.url), 'utf8')
      signal.throwIfAborted()
      guard()
      if (link.filePanel !== desk) reject('连接已关闭。')
      desk.last = Date.now()
      return { page, meta: desk.meta, ticket: desk.ticket }
    }
    if (!desk?.queue || desk.session !== session || body.ticket !== desk.ticket)
      reject('文件面板已失效，请关闭并重新打开。')
    desk.last = Date.now()
    const result = await desk.queue.request(body.request)
    signal.throwIfAborted()
    guard()
    return result
  } catch (e) {
    throw new Error(safeError(e))
  }
}
