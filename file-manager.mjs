import { createHash, randomUUID } from 'node:crypto'
import { hostname, userInfo } from 'node:os'
import path from 'node:path'
import { readFile } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { archiveStep, temporary, windowsZip } from './file-archive.mjs'
import { openJournal, newParts, partPaths, transferScope } from './file-resume.mjs'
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
const emptyDigest = () => createHash('sha256').digest('hex')
const inconsistent = () => reject('续传校验不一致。请取消此任务，核对源文件后重新传输。')
const retryable = (e) =>
  e?.retryable ||
  ['ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'ETIMEDOUT', 'ENETDOWN', 'ENETUNREACH', 'EHOSTUNREACH'].includes(e?.code)

// Both endpoints hash locally. The transport carries only digests and the
// remaining bytes, including when the Windows machine is the source.
async function proof(store, source, j, checkpoint, staged = false, prefix) {
  return archiveStep(
    store,
    { op: 'proof', source, staged, prefix, output: temporary(store, store.archiveDir || store.paths.dirname(source)) },
    j,
    checkpoint,
  )
}

async function resumeOffset(src, p, n, dst, tmp, existing, key, j, checkpoint, fromSaved = false) {
  const c = j.cursor?.key === key ? j.cursor : null
  if (existing.dir || existing.size > n || (c && c.offset > existing.size)) inconsistent()
  // Parallel writes can leave a hole in the final, unacknowledged window.
  // Replay that window only after validating all preceding bytes.
  let offset = existing.size
  if (c && (fromSaved || offset - c.offset <= WINDOW * CHUNK)) offset = c.offset
  const a = await proof(src, p, j, checkpoint, !!j.archive, offset)
  const b = await proof(dst, tmp, j, checkpoint, true, offset)
  // A process crash can leave several windows beyond the last durable
  // checkpoint. If the speculative tail is torn, verify the checkpoint itself.
  if (c && offset > c.offset && a.prefix !== b.prefix)
    return resumeOffset(src, p, n, dst, tmp, existing, key, j, checkpoint, true)
  if (
    a.bytes !== n ||
    b.bytes !== existing.size ||
    a.prefix !== b.prefix ||
    (c?.full && a.hash !== c.full) ||
    (c?.prefix && c.offset === offset && a.prefix !== c.prefix) ||
    (j.archive && j.kit.zipHash !== a.hash)
  )
    inconsistent()
  return { offset, full: a.hash }
}

const fileKey = (j) =>
  createHash('sha256')
    .update(j.current || j.name)
    .digest('hex')
async function stream(src, p, n, j, checkpoint, dst, tmp, existing, stamp) {
  const hash = createHash('sha256')
  const key = fileKey(j)
  if (existing && j.cursor?.key === key && j.cursor.stamp !== stamp) inconsistent()
  const resumed = existing ? await resumeOffset(src, p, n, dst, tmp, existing, key, j, checkpoint) : null
  const start = resumed?.offset || 0
  await checkpoint()
  const input = await src.io.open(p, false)
  let output
  try {
    if (dst) {
      output = await dst.io.open(tmp, existing ? 'resume' : true)
      const first = !j.hasData
      j.hasData = true
      j.cursor = { key, stamp, offset: start, ...(resumed ? { full: resumed.full } : { prefix: emptyDigest() }) }
      j.bytes += start
      j.reused += start
      j.state = 'running'
      if (first) await j.save()
    }
    for (let at = start; at < n; at += WINDOW * CHUNK) {
      await checkpoint()
      const offsets = []
      for (let k = 0; k < WINDOW && at + CHUNK * k < n; k++) offsets.push(at + CHUNK * k)
      const data = await batch(offsets, (offset) => input.read(offset, Math.min(n - offset, CHUNK)))
      if (!resumed) for (const bytes of data) hash.update(bytes)
      if (output) {
        await batch(data, (bytes, k) => output.write(offsets[k], bytes))
        const end = Math.min(n, at + WINDOW * CHUNK)
        j.bytes += end - at
        j.cursor.offset = end
        if (!resumed) j.cursor.prefix = hash.copy().digest('hex')
        await j.save(false)
      }
    }
    return resumed?.full || hash.digest('hex')
  } finally {
    try {
      await input.close()
    } finally {
      if (output) await output.close()
    }
  }
}

// All paths here are derived from private UUIDs created by the queue, never
// from a path in a control request. Reject links before descending. Only
// remove children corresponding to source names when cleaning a restored tree.
async function removePart(store, p, tree, src, original, depth = 0) {
  if (depth > 512) reject('暂存路径过深。')
  const f = await store.lookup(p)
  if (!f) return
  if (f.dir !== tree) reject('暂存文件类型已变化。')
  if (tree) {
    const pages = store.io.batches?.(p) ?? [store.io.list(p)]
    const children = []
    for await (const batch of pages)
      for (const c of batch) {
        const name = store.name(c.name)
        if (c.blocked) reject('暂存目录中有特殊文件。')
        children.push({ ...c, name })
      }
    for (const child of children) {
      const source = src.paths.join(original, src.name(child.name))
      const match = await src.stat(source)
      if (child.dir !== match.dir) reject('暂存目录中有未知项目。')
      await removePart(store, store.paths.join(p, child.name), child.dir, src, source, depth + 1)
    }
  }
  await store.io.remove(p, tree)
}

async function cleanup(j, stores) {
  const src = stores[j.from],
    dst = stores[j.to]
  const { receive, packed, extract } = partPaths(j, stores)
  const original = src.paths.join(j.parent, j.item.name)
  const clear = async (flag, store, p, dir) => {
    if (!j[flag]) return
    try {
      await store.directory(store.paths.dirname(p))
      if (dir) await src.directory(j.parent)
      await removePart(store, p, dir, src, original)
      j[flag] = false
    } catch {
      j.partial = p
    }
  }
  await clear('hasExtract', dst, extract, j.item.dir)
  await clear('hasData', dst, receive, !j.archive && j.item.dir)
  await clear('hasPack', src, packed, false)
  if (!j.hasPack) delete j.kit
}

// Preserve the fully generated ZIP until publication. A reconnect after
// packing checks the original tree and the exact archive, not just its size.
async function compressed(j, stores, source, final, checkpoint) {
  const src = stores[j.from],
    dst = stores[j.to],
    here = j.from === j.to
  let { packed, receive, extract } = partPaths(j, stores)
  const restore = j.archive === 'unpack'
  let result = j.kit
  j.current = j.item.name
  if (result) {
    const snapshot = await proof(src, source.p, j, checkpoint)
    if (snapshot.hash !== result.sourceHash || snapshot.bytes !== result.bytes)
      reject('压缩后源文件或目录内容已变化，请取消并重新传输。')
    if (here || !j.hasData) {
      const file = await proof(src, packed, j, checkpoint, true)
      if (file.hash !== result.zipHash) inconsistent()
    }
    j.reusedZip = true
  } else {
    // A lost pack receipt is not proof of ownership or completeness. Leave
    // any unconfirmed worker output alone and use a new exclusive path.
    if (j.restored && (await src.lookup(packed))) {
      j.partial = packed
      j.parts.packed = randomUUID()
      packed = partPaths(j, stores).packed
      await j.save()
    }
    result = await archiveStep(src, { op: 'pack', source: source.p, output: packed }, j, checkpoint)
    j.kit = result
    j.hasPack = true
  }
  j.entries = result.entries
  j.rawBytes = result.bytes
  j.packedBytes = j.total = result.size
  await j.save()
  await checkpoint()
  const file = await src.stat(packed)
  if (file.dir || file.size !== result.size) inconsistent()
  await src.selected(j.parent, j.item)
  if (here) {
    await checkpoint()
    await dst.move(packed, final, false)
    j.hasPack = false
    j.bytes = j.total
  } else {
    const existing = j.hasData ? await dst.stat(receive) : null
    const digest = await stream(src, packed, result.size, j, checkpoint, dst, receive, existing)
    if (digest !== result.zipHash) inconsistent()
    await checkpoint()
    if ((await dst.stat(receive)).size !== result.size) inconsistent()
    await dst.free(final)
    // An earlier interrupted extraction is never merged into a new result.
    if (j.hasExtract) {
      await removePart(dst, extract, source.dir, src, source.p)
      j.hasExtract = false
    }
    if (restore && j.restored && (await dst.lookup(extract))) {
      j.partial = extract
      j.parts.extract = randomUUID()
      extract = partPaths(j, stores).extract
    }
    await j.save()
    await archiveStep(
      dst,
      {
        op: 'unpack',
        source: receive,
        output: extract,
        expected: result,
        digest,
        root: j.item.name,
        directory: source.dir,
        verifyOnly: !restore,
      },
      j,
      checkpoint,
    )
    j.hasExtract = restore
    await checkpoint()
    await dst.directory(j.dst)
    await dst.move(restore ? extract : receive, final, restore && source.dir)
    if (!restore) j.hasData = false
    j.hasExtract = false
  }
  j.published = true
  await cleanup(j, stores)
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
  if (j.restored && !j.hasData && j.from !== j.to) {
    const previous = partPaths(j, stores).receive
    if (await dst.lookup(previous)) {
      j.partial = previous
      j.parts.receive = randomUUID()
      await j.save()
    }
  }
  if (j.archive) return compressed(j, stores, source, final, checkpoint)
  if (src === dst && j.move) {
    await checkpoint()
    await src.move(source.p, final, source.dir)
    j.published = true
    return
  }
  j.discovering = source.dir
  const staging = partPaths(j, stores).receive
  const resuming = !!j.hasData
  if (resuming && !(await dst.lookup(staging))) reject('未找到续传文件，原件已保留。请取消并重新传输。')
  j.state = 'running'
  for await (const f of walk(source, '', 0)) {
    j.current = f.relative || j.name
    await check(f)
    const tmp = f.relative ? dst.paths.join(staging, f.relative) : staging
    const previous = resuming ? await dst.lookup(tmp) : null
    if (previous && previous.dir !== f.dir) inconsistent()
    if (f.dir) {
      if (!previous) {
        await dst.io.mkdir(tmp)
        if (!j.hasData) {
          j.hasData = true
          await j.save()
        }
      }
    } else {
      const unfinished = previous && j.cursor?.key === fileKey(j) && j.cursor.offset < f.size
      if (source.dir && previous?.size === f.size && !unfinished) {
        // Validate all completed children in one endpoint pass before
        // publishing. Never start a new SSH process for each small file.
        j.bytes += f.size
        j.reused += f.size
      } else {
        f.digest = await stream(src, f.p, f.size, j, checkpoint, dst, tmp, previous, src.stamp(f))
      }
      if ((await dst.stat(tmp)).size !== f.size) reject('写入长度不匹配。')
      await check(f)
    }
    j.processed++
    await j.save(false)
  }
  j.discovering = false
  if (resuming) {
    const a =
      !source.dir && j.cursor?.full && !j.move
        ? { hash: j.cursor.full, bytes: source.size, entries: 1 }
        : await proof(src, source.p, j, checkpoint)
    const b = await proof(dst, staging, j, checkpoint, true)
    if (
      a.hash !== b.hash ||
      a.bytes !== j.total ||
      a.entries !== j.entries ||
      (j.cursor?.full && !source.dir && a.hash !== j.cursor.full)
    )
      inconsistent()
    await check(source)
  } else if (j.move) {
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
  j.hasData = false
  j.published = true
  if (j.move) {
    // Recheck the tree *after* publish. A lost rename receipt must never
    // cause an automatic replay of a source-side recycle.
    await j.save()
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
}

export function fileQueue(stores, signal, guard = () => {}, { journal, retryDelays = [900, 2500] } = {}) {
  const jobs = journal?.jobs || []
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
      reused: j.reused,
      reusedZip: j.reusedZip,
      retry: j.retry,
      notice: j.notice,
      discard: j.discard,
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
  const persist = async () => {
    if (journal)
      try {
        await journal.save(jobs)
      } catch {
        throw new Error('无法保存续传进度，请检查 DSH 数据目录的权限和剩余空间。')
      }
  }
  let idle = Promise.resolve()
  async function execute(j) {
    let last = 0,
      bytes = 0
    j.save = async (force = true) => {
      if (!journal) return
      if (!force && Date.now() - last < 3000 && j.bytes - bytes < 32 * 1024 * 1024) return
      await persist()
      last = Date.now()
      bytes = j.bytes
    }
    for (let attempt = 0; ; attempt++) {
      const recovering = j.restored || j.hasData || j.hasPack
      const prior = { bytes: j.bytes, total: j.total, processed: j.processed }
      try {
        guard()
        if (j.cancel || j.discard) cancelled()
        Object.assign(j, {
          bytes: 0,
          reused: 0,
          processed: 0,
          entries: 0,
          total: 0,
          checkedBytes: 0,
          extractedBytes: 0,
          current: null,
          discovering: false,
          error: undefined,
          reusedZip: false,
        })
        await run(j, stores, signal)
        j.state = 'done'
        if (j.partial) j.error = '目标已完成，未能清理暂存路径 ' + j.partial
      } catch (e) {
        const transient = retryable(e)
        const pending =
          !j.published &&
          !j.cancel &&
          !j.discard &&
          (signal.aborted || transient || e?.interrupted || (recovering && !!(j.hasData || j.hasPack)))
        if (pending) {
          if (prior.bytes > j.bytes) Object.assign(j, prior)
          j.restored = true
          if (!signal.aborted && transient && attempt < retryDelays.length) {
            j.state = 'retrying'
            j.retry = attempt + 1
            await j.save()
            await sleep(retryDelays[attempt], undefined, { signal }).catch(() => {})
            if (!signal.aborted) continue
          }
          j.state = 'waiting'
          j.paused = true
          j.notice = signal.aborted ? '连接已断开，重新连接后可继续。' : safeError(e)
        } else {
          if (!j.published) await cleanup(j, stores)
          if (j.partial && (j.cancel || j.discard)) {
            j.state = 'waiting'
            j.paused = true
            j.discard = true
            j.notice = '暂存文件清理未完成，请重试清理。' + j.partial
          } else {
            j.state = j.cancel || j.discard ? 'cancelled' : 'failed'
            j.error =
              (j.published ? '目标已写入，请核对源文件。' : '') +
              (j.state === 'cancelled' ? '操作已取消，原件已保留。' : safeError(e)) +
              (j.partial ? ' 残留暂存路径 ' + j.partial : '')
          }
        }
      }
      await j.save()
      return
    }
  }
  function pump() {
    if (working) return
    working = true
    idle = (async () => {
      try {
        while (!signal.aborted) {
          const j = jobs.find((x) => x.state === 'queued' && !x.paused)
          if (!j) break
          try {
            await execute(j)
          } catch (err) {
            j.state = j.published ? 'failed' : 'waiting'
            j.paused = !j.published
            if (j.published) j.error = safeError(err)
            else j.notice = safeError(err)
          }
          if (terminal(j)) j.paused = false
          revision++
        }
      } finally {
        working = false
      }
    })()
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
            j.cancel = j.discard = true
            j.partial = undefined
            if (j.state === 'waiting') j.state = 'queued'
          } else if (cmd === 'resume' && j.state === 'waiting') {
            if (j.discard) {
              j.paused = true
              continue
            }
            j.notice = undefined
            j.retry = 0
            j.state = 'queued'
          }
        }
        await persist()
        pump()
      }
      revision++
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
          if (
            jobs.some(
              (j) => !terminal(j) && j.to === body.to && dst.key(dst.paths.join(j.dst, j.name)) === dst.key(target),
            )
          )
            reject('队列中已有相同目标，请继续原任务或先取消。')
          reserved.add(dst.key(name))
          store.name(item.name)
          if (store.inside(store.paths.join(base, item.name), store.bin)) reject('不能传输回收站或它的上级目录。')
          if (typeof item.version !== 'string' || !/^[a-f0-9]{64}$/.test(item.version) || typeof item.dir !== 'boolean')
            reject('请刷新目录后重新选择项目。')
          return {
            id: randomUUID(),
            parts: newParts(),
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
          }
        })
        jobs.push(...next)
        try {
          await persist()
        } catch (e) {
          jobs.splice(jobs.length - next.length)
          throw e
        }
        pump()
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
  if (journal)
    signal.addEventListener(
      'abort',
      async () => {
        await chain
        await idle
        await journal.close()
      },
      { once: true },
    )
  return { request, busy: () => jobs.some((j) => !terminal(j) && !j.paused) }
}

// UI-only capability. It is never added to workspace status, tools or PTC.
// Reopening the panel in the same chat reattaches to its live queue.
export async function panelRequest({
  home,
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
          const journal = home
            ? await openJournal(home, transferScope(workspace, link, homes), stores, live)
            : undefined
          if (live.aborted) {
            await journal?.close()
            live.throwIfAborted()
          }
          desk.queue = fileQueue(stores, live, guard, { journal })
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
