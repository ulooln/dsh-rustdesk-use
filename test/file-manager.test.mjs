import assert from 'node:assert/strict'
import test from 'node:test'
import { spawn } from 'node:child_process'
import { randomBytes, createHash } from 'node:crypto'
import { zipWorker, zipTrailer } from '../file-zip.mjs'
import { temporary, windowsZip } from '../file-archive.mjs'
import { mkdtemp, mkdir, writeFile, readFile, readdir, stat, symlink } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileStore, localFiles } from '../file-store.mjs'
import { fileQueue } from '../file-manager.mjs'
import { sftpFiles } from '../sftp-files.mjs'
import { createWorkspace } from '../workspace.mjs'
import { registry } from './registry.mjs'

const base = path.resolve(process.env.VM_TEST_DIR || tmpdir())
const host = {
  name: 'test',
  user: 'tester',
  rustdeskId: '123456789',
  port: 22011,
  identityFile: path.join(base, 'key'),
  exchangeDir: base,
}
async function folders() {
  const home = await mkdtemp(path.join(base, 'file-desk-'))
  const dirs = ['本机 files', '目标机 files'].map((p) => path.join(home, p))
  for (const dir of dirs) await mkdir(dir)
  return { home, dirs }
}
async function wait(request) {
  for (let i = 0; i < 500; i++) {
    const j = (await request({ op: 'status' })).jobs.at(-1)
    if (j.done) return j
    await sleep(20)
  }
  assert.fail('queue timeout')
}
async function exercise(t, remote) {
  const { dirs } = await folders(),
    controller = new AbortController()
  t.after(() => controller.abort())
  const io = remote
    ? sftpFiles(host, controller.signal, {
        launch: (cmd, args, opts) => {
          assert.equal(cmd, 'ssh')
          assert.ok(args.includes('StrictHostKeyChecking=yes'))
          assert.deepEqual(args.slice(-2), ['127.0.0.1', 'sftp'])
          return spawn(process.env.VM_TEST_SFTP, ['-e'], opts)
        },
        encodePath: (p) => p.replace(/^([a-z]):/i, (_, drive) => '/' + drive.toLowerCase()).replaceAll('\\', '/'),
      })
    : localFiles
  const stores = [fileStore(localFiles, dirs[0]), fileStore(io, dirs[1])]
  const { request } = fileQueue(stores, controller.signal)
  const list = async (side, trash = false) => (await request({ op: 'list', side, trash, path: dirs[side] })).entries
  const name = '测试 [1] & lab'
  const bytes = randomBytes(2 * 1024 * 1024 + 253)
  await mkdir(path.join(dirs[0], name))
  await writeFile(path.join(dirs[0], name, '文 本.bin'), bytes)
  await writeFile(path.join(dirs[0], name, 'empty'), Buffer.alloc(0))
  const copy = async (side, move, as) => {
    const items = await list(side)
    assert.ok(items.length)
    await request({
      op: 'transfer',
      side,
      path: dirs[side],
      to: 1 - side,
      destination: dirs[1 - side],
      items: [{ ...items[0], as }],
      move,
    })
    return wait(request)
  }
  const sent = await copy(0, false)
  assert.equal(sent.state, 'done', sent.error)
  assert.equal(sent.bytes, bytes.length)
  assert.deepEqual(await readFile(path.join(dirs[1], name, '文 本.bin')), bytes)
  assert.equal((await stat(path.join(dirs[1], name, 'empty'))).size, 0)
  assert.equal((await copy(0, false)).state, 'failed')
  const items = await list(1)
  await request({ op: 'rename', side: 1, path: dirs[1], items, name: '新 名' })
  const back = await copy(1, true, '取回')
  assert.equal(back.state, 'done', back.error)
  assert.deepEqual(await readFile(path.join(dirs[0], '取回', '文 本.bin')), bytes)
  assert.equal((await list(1)).length, 0)
  const trash = await list(1, true)
  assert.equal(trash[0].name, '新 名')
  await request({ op: 'restore', side: 1, items: trash })
  assert.deepEqual(await readFile(path.join(dirs[1], '新 名', '文 本.bin')), bytes)
  await request({ op: 'mkdir', side: 1, path: dirs[1], name: '中文' })
  assert.equal((await list(1)).length, 2)
  await request({ op: 'recycle', side: 1, path: dirs[1], items: await list(1) })
  assert.equal((await list(1, true)).length, 2)
  assert.equal((await list(0, true)).length, 0)
  assert.equal((await readdir(dirs[1])).length, 1)
  controller.abort()
  await assert.rejects(request({ op: 'status' }))
}
test('panel file operations, recursive move with readback, restore and no clobber', (t) => exercise(t, false))

test('POSIX home trash has a paired freedesktop receipt and restore refuses overwrite', async () => {
  const { home } = await folders()
  // Use POSIX paths even on the Windows CI host, with a private on-disk root.
  const disk = (p) => path.join(home, p.slice(1))
  const io = { paths: path.posix }
  for (const k of ['stat', 'list', 'open', 'mkdir', 'remove']) io[k] = (p, ...rest) => localFiles[k](disk(p), ...rest)
  io.rename = (a, b, dir) => localFiles.rename(disk(a), disk(b), dir)
  const trash = '/home/user/.local/share/Trash'
  const store = fileStore(io, '/home/user', { trash })
  const base = '/home/user/project',
    file = base + '/文档 #1%.md'
  await mkdir(disk(base), { recursive: true })
  await writeFile(disk(file), 'original')
  const [item] = (await store.list(base)).entries
  const id = await store.recycle(base, item)
  const info = await readFile(disk(trash + '/info/' + id + '.trashinfo'), 'utf8')
  assert.equal(decodeURIComponent(info.split('\n')[1].slice(5)), file)
  assert.match(info, /^DeletionDate=\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/m)
  assert.equal(await readFile(disk(trash + '/files/' + id), 'utf8'), 'original')
  await writeFile(disk(file), 'concurrent')
  const [entry] = (await store.recycled()).entries
  await assert.rejects(store.restore(entry), /同名/)
  assert.equal(await readFile(disk(file), 'utf8'), 'concurrent')
  await io.rename(file, file + '.other', false)
  await store.restore(entry)
  assert.equal(await readFile(disk(file), 'utf8'), 'original')
})
test(
  'OpenSSH subsystem: two-way binary files, folders and account trash',
  { skip: !process.env.VM_TEST_SFTP || process.platform !== 'win32' },
  (t) => exercise(t, true),
)

test('reject reserved names, traversal, stale or linked entries, and self-copy', async () => {
  const { dirs } = await folders()
  const store = fileStore(localFiles, dirs[0])
  const win = fileStore({ paths: path.win32 }, 'C:\\Users\\test')
  for (const s of ['C:relative', '\\\\server\\x', 'C:\\..\\file', 'C:\\foo:ads', 'C:\\con.txt', 'C:\\dir.', 'C:\\.\\e'])
    assert.throws(() => win.normalize(s))
  const { request } = fileQueue([store, fileStore(localFiles, dirs[1])], new AbortController().signal)
  const file = path.join(dirs[0], 'test.txt')
  await writeFile(file, 'previous')
  const items = (await store.list(dirs[0])).entries
  await writeFile(file, 'new')
  await assert.rejects(request({ op: 'recycle', side: 0, path: dirs[0], items }), /变化/)
  await assert.rejects(request({ op: 'mkdir', side: 0, path: dirs[0], name: '../escape' }))
  await symlink(dirs[1], path.join(dirs[0], 'junction'), 'junction')
  await assert.rejects(store.list(path.join(dirs[0], 'junction')))
  const dir = path.join(dirs[0], 'folder')
  await mkdir(dir)
  await request({
    op: 'transfer',
    side: 0,
    to: 0,
    path: dirs[0],
    destination: dir,
    items: (await store.list(dirs[0])).entries.filter((x) => x.dir),
  })
  assert.equal((await wait(request)).state, 'failed')
  assert.deepEqual(await readdir(dir), [])
})

test('pause, cancel, staged cleanup and failed SHA-256 verification preserve source', async () => {
  const { dirs } = await folders()
  const faulty = {
    ...localFiles,
    async open(p, write) {
      const f = await localFiles.open(p, write)
      const original = f.read
      f.read = async (...args) => {
        const buf = await original(...args)
        buf[0] ^= 1
        return buf
      }
      return f
    },
  }
  const from = fileStore(localFiles, dirs[0])
  const { request } = fileQueue([from, fileStore(faulty, dirs[1])], new AbortController().signal)
  const file = path.join(dirs[0], 'source')
  const buf = randomBytes(550000)
  await writeFile(file, buf)
  const args = {
    op: 'transfer',
    side: 0,
    path: dirs[0],
    to: 1,
    destination: dirs[1],
    move: true,
    items: (await from.list(dirs[0])).entries,
  }
  const { jobs } = await request(args)
  const control = (command) => request({ op: 'control', command, job: jobs[0].id })
  assert.equal((await control('pause')).jobs[0].paused, true)
  await sleep(50)
  await control('cancel')
  assert.equal((await wait(request)).state, 'cancelled')
  await request(args)
  assert.match((await wait(request)).error, /SHA-256/)
  assert.deepEqual(await readdir(dirs[1]), [])
  assert.deepEqual(await readFile(file), buf)
})

test('only a live operator panel can address this workspace and connection', async (t) => {
  const { home, dirs } = await folders()
  const sessions = new Map(
    ['a', 'b', 'child', 'other'].map((id) => [id, { id, header: id === 'child' ? { origin: 'subagent' } : {} }]),
  )
  const workspaceRegistry = registry(['a', 'b', 'child'], ['other'])
  workspaceRegistry.get('workspace-0').path = dirs[0]
  const vm = createWorkspace(home, {
    sessions,
    workspaceRegistry,
    filePanelOptions: {
      remoteFactory: () => ({ ...localFiles, home: async () => dirs[1], close() {} }),
      localTrash: path.join(dirs[0], 'trash'),
    },
    send: async () => ({
      meta: { state: 'ready', os: 'Windows', root: dirs[1], hostname: 'lab', integrity: 'medium', elevated: false },
    }),
  })
  t.after(() => vm.dispose())
  const ui = (action, more = {}) => vm.ui({ sessionId: 'a', action, ...more }, new AbortController().signal)
  await ui('save', { host })
  const active = (await ui('connect', { name: 'test', project: 'demo' })).active
  const scope = { expectedWorkspaceId: 'workspace-0', revision: active.access.revision }
  await assert.rejects(ui('fileOpen', { ...scope, sessionId: 'child' }))
  await assert.rejects(ui('fileOpen', { ...scope, sessionId: 'other' }))
  for (const sessionId of ['child','other']) await assert.rejects(ui('fileAuthorize',{...scope,sessionId}))
  await assert.rejects(ui('fileAuthorize',{...scope,revision:'old'}))
  await assert.rejects(ui('fileOpen',scope),/打开凭证/)
  const expired=await ui('fileAuthorize',scope)
  const now=performance.now()
  const clock=t.mock.method(performance,'now',()=>now+30001)
  try { await assert.rejects(ui('fileOpen',{...scope,...expired}),/打开凭证/) }
  finally { clock.mock.restore() }
  const {grant}=await ui('fileAuthorize',scope)
  assert.ok(grant)
  assert.ok(!JSON.stringify(await ui('list')).includes(grant))
  assert.ok(!JSON.stringify(await vm.tool('status',{}, {agent:{session:sessions.get('a')},signal:new AbortController().signal})).includes(grant))
  await assert.rejects(ui('fileOpen',{...scope,sessionId:'b',grant}),/打开凭证/)
  await assert.rejects(ui('fileOpen',{...scope,revision:'wrong',grant}))
  const { ticket, page } = await ui('fileOpen', {...scope,grant})
  await assert.rejects(ui('fileOpen',{...scope,grant}),/打开凭证/)
  assert.ok(ticket && ticket!==grant && !page.includes(grant) && !page.includes(ticket))
  assert.match(page, /传输队列/)
  assert.doesNotMatch(page, /模拟数据|SDK-Windows.zip|skyer@/)
  const args = { ...scope, ticket, request: { op: 'list', side: 0, path: dirs[0] } }
  await assert.rejects(ui('fileRequest', { ...args, ticket: 'bad' }))
  assert.equal((await ui('fileRequest', args)).entries.length, 0)
  assert.ok(!JSON.stringify(await ui('list')).includes(ticket))
  const stale=await ui('fileAuthorize',scope)
  await ui('disconnect', scope)
  const next=await ui('connect', { name: 'test', project: 'demo' })
  await assert.rejects(ui('fileOpen',{...scope,...stale,revision:next.active.access.revision}),/打开凭证/)
  await assert.rejects(ui('fileRequest', args))
})

test('direct transfer writes the first batch before asking for the rest of the tree', async () => {
  const { dirs } = await folders()
  const name = 'large tree',
    source = path.join(dirs[0], name)
  await mkdir(source)
  await writeFile(path.join(source, 'first'), 'abc')
  await writeFile(path.join(source, 'last'), 'end')
  let progress
  const io = {
    ...localFiles,
    async *batches(p) {
      if (p !== source) {
        yield* localFiles.batches(p)
        return
      }
      yield [{ ...(await localFiles.stat(path.join(p, 'first'))), name: 'first' }]
      progress = (await request({ op: 'status' })).jobs[0]
      yield [{ ...(await localFiles.stat(path.join(p, 'last'))), name: 'last' }]
    },
  }
  const { request } = fileQueue([fileStore(io, dirs[0]), fileStore(localFiles, dirs[1])], new AbortController().signal)
  const items = (await request({ op: 'list', side: 0, path: dirs[0] })).entries
  await request({ op: 'transfer', side: 0, path: dirs[0], items, to: 1, destination: dirs[1] })
  const j = await wait(request)
  assert.equal(j.state, 'done', j.error)
  assert.equal(progress.discovering, true)
  assert.equal(progress.bytes, 3)
  assert.equal(j.entries, 3)
  assert.equal(j.bytes, 6)
  assert.equal(j.discovering, false)
})

test('ZIP64 trailer supports many entries and 64-bit offsets, and small ZIP stays classic', () => {
  assert.equal(zipTrailer(10, 11, 12).length, 22)
  const offset = 6 * 1024 ** 3
  for (const [count, pos] of [
    [65535, 1234],
    [70000, offset],
    [1, offset],
  ]) {
    const tail = zipTrailer(count, pos, 1024)
    assert.equal(tail.readUInt32LE(0), 0x06064b50)
    assert.equal(tail.readBigUInt64LE(32), BigInt(count))
    assert.equal(tail.readBigUInt64LE(48), BigInt(pos))
    assert.equal(tail.readBigUInt64LE(64), BigInt(pos + 1024))
    assert.equal(tail.readUInt32LE(76), 0x06054b50)
  }
})

async function zipCase(t, remote) {
  const { dirs } = await folders()
  const controller = new AbortController()
  t.after(() => controller.abort())
  const name = '图像 & 模型',
    src = path.join(dirs[0], name)
  await mkdir(src)
  const jpeg = randomBytes(350012),
    weights = Buffer.alloc(750009, 17)
  await writeFile(path.join(src, '照片.jpg'), jpeg)
  await writeFile(path.join(src, 'weights.bin'), weights)
  await writeFile(path.join(src, 'empty'), Buffer.alloc(0))
  await mkdir(path.join(src, '空文件夹'))
  const io = remote
    ? sftpFiles(host, controller.signal, {
        launch: (_cmd, _args, opts) => spawn(process.env.VM_TEST_SFTP, ['-e'], opts),
        encodePath: (p) => p.replace(/^([a-z]):/i, (_, drive) => '/' + drive.toLowerCase()).replaceAll('\\', '/'),
      })
    : localFiles
  const stores = [fileStore(localFiles, dirs[0]), fileStore(io, dirs[1])]
  const { request } = fileQueue(stores, controller.signal)
  const copy = async (side, to, archive, as) => {
    const list = await request({ op: 'list', side, path: dirs[side] })
    const item = list.entries.find((f) => f.name === name)
    assert.ok(item)
    await request({
      op: 'transfer',
      side,
      to,
      path: dirs[side],
      destination: dirs[to],
      archive,
      items: [{ ...item, as }],
    })
    return wait(request)
  }
  const sent = await copy(0, 1, 'unpack', name)
  assert.equal(sent.state, 'done', sent.error)
  assert.equal(sent.entries, 5)
  assert.equal(sent.rawBytes, jpeg.length + weights.length)
  assert.equal(sent.bytes, sent.packedBytes)
  assert.ok(sent.bytes < sent.rawBytes)
  assert.equal((await copy(0, 1, 'unpack', name)).state, 'failed')
  const back = await copy(1, 0, 'unpack', '副本')
  assert.equal(back.state, 'done', back.error)
  for (const p of [src, path.join(dirs[1], name), path.join(dirs[0], '副本')]) {
    assert.deepEqual(await readFile(path.join(p, '照片.jpg')), jpeg)
    assert.deepEqual(await readFile(path.join(p, 'weights.bin')), weights)
    assert.equal((await stat(path.join(p, 'empty'))).size, 0)
    assert.deepEqual(await readdir(path.join(p, '空文件夹')), [])
  }
  for (const dest of [0, 1]) {
    const saved = await copy(0, dest, 'zip', name + '.zip')
    assert.equal(saved.state, 'done', saved.error)
    const data = await readFile(path.join(dirs[dest], name + '.zip'))
    assert.equal(data.readUInt32LE(), 0x04034b50)
    assert.equal(data.readUInt32LE(data.length - 22), 0x06054b50)
    assert.ok(data.includes(Buffer.from(name + '/照片.jpg')))
    assert.ok(!(await readdir(dirs[dest])).some((n) => n.endsWith('.part')))
  }
}
test('ZIP copy, unpack, same-side ZIP and remote ZIP preserve originals and empty directories', (t) =>
  zipCase(t, false))
test(
  'OpenSSH SFTP sends only the archive in both directions',
  { skip: !process.env.VM_TEST_SFTP || process.platform !== 'win32' },
  (t) => zipCase(t, true),
)

test('ZIP refuses wrong digests, member traversal, clobber and cancellation during extraction', async () => {
  const { dirs } = await folders()
  const output = temporary(localFiles, dirs[1]),
    source = temporary(localFiles, dirs[0])
  const root = 'test',
    dir = path.join(dirs[0], root)
  await mkdir(dir)
  await writeFile(path.join(dir, 'abc'), 'test file')
  const expected = await zipWorker({ op: 'pack', source: dir, output: source })
  const data = await readFile(source)
  const sha = () => createHash('sha256').update(data).digest('hex')
  const task = { op: 'unpack', source, output, root, directory: true, expected, digest: sha() }
  await assert.rejects(zipWorker({ ...task, digest: '0'.repeat(64) }), /CHECKSUM/)
  await assert.rejects(
    zipWorker(task, async (n, b) => {
      if (b) throw new Error('cancelled')
    }),
    /cancelled/,
  )
  assert.deepEqual(await readdir(dirs[1]), [])
  await writeFile(output, 'existing')
  await assert.rejects(zipWorker(task), { code: 'EEXIST' })
  assert.equal(await readFile(output, 'utf8'), 'existing')
  const bad = data.indexOf(Buffer.from('test/abc'))
  assert.ok(bad > 0)
  data.write('../x/abc', bad)
  await writeFile(source, data)
  await assert.rejects(zipWorker({ ...task, digest: sha(), output: temporary(localFiles, dirs[1]) }), /NAME|PATH/)
  assert.deepEqual(await readdir(dirs[1]), [path.basename(output)])
  assert.equal(await readFile(path.join(dir, 'abc'), 'utf8'), 'test file')
})

test('ZIP keeps pack work cancellable, removes temporary files and rejects move semantics', async () => {
  const { dirs } = await folders()
  const file = path.join(dirs[0], 'large')
  await writeFile(file, Buffer.alloc(2 ** 20))
  const stores = dirs.map((d) => fileStore(localFiles, d))
  const { request } = fileQueue(stores, new AbortController().signal)
  const items = (await request({ op: 'list', side: 0, path: dirs[0] })).entries
  const args = { op: 'transfer', path: dirs[0], side: 0, to: 1, destination: dirs[1], items, archive: 'unpack' }
  await assert.rejects(request({ ...args, move: true }), /压缩方式/)
  await assert.rejects(request({ ...args, archive: 'zip' }), /zip/)
  let started
  const ready = new Promise((resolve) => {
    started = resolve
  })
  stores[0].archive = async (task, report, j) =>
    zipWorker(task, async (...status) => {
      report(...status)
      started()
      while (!j.cancel) await sleep(10)
      throw new Error('STOP')
    })
  const { jobs } = await request(args)
  await ready
  const control = (command) => request({ op: 'control', command, job: jobs[0].id })
  assert.equal((await control('pause')).jobs[0].paused, true)
  await control('cancel')
  assert.equal((await wait(request)).state, 'cancelled')
  assert.deepEqual(await readdir(dirs[0]), ['large'])
  assert.deepEqual(await readdir(dirs[1]), [])
})

test('Windows worker wire format carries both the old prefix and exact resume block hashes', async () => {
  const { dirs } = await folders()
  const source = path.join(dirs[0], 'test-source')
  const stride = 512 * 1024
  const data = randomBytes(3 * stride + 147)
  await writeFile(source, data)
  const runner = { path: 'C:\\DshVM\\runtime', tokenStamp: 'S-1-5-21-1234-5678-9999-1001 0 8192 0' }
  const execute = async (target, command, input, signal, timeout, limit, observe) => {
    const child = spawn(process.execPath, ['--input-type=module', '-'], { signal, windowsHide: true })
    const chunks = []
    child.stdout.on('data', (chunk) => {
      chunks.push(chunk)
      observe(chunk)
    })
    const exit = new Promise((resolve, reject) => child.once('error', reject).once('close', resolve))
    child.stdin.end(input)
    assert.equal(await exit, 0)
    return { stdout: Buffer.concat(chunks) }
  }
  const run = windowsZip(host, runner, localFiles, new AbortController().signal, execute)
  const result = await run(
    {
      op: 'proof',
      source,
      output: temporary(localFiles, dirs[1]),
      segmentSize: stride,
      compareBytes: stride + 37,
      prefix: 2 * stride,
    },
    () => {},
    {},
  )
  const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
  assert.equal(result.hash, sha(data))
  assert.equal(result.prefix, sha(data.subarray(0, 2 * stride)))
  assert.deepEqual(result.segments, [sha(data.subarray(0, stride)), sha(data.subarray(stride, stride + 37))])
  assert.deepEqual(await readdir(dirs[1]), [])
})

test('a silent Windows ZIP worker times out, releases its marker and leaves the source intact', async () => {
  const { dirs } = await folders()
  const task = { op: 'pack', source: path.join(dirs[0], 'data'), output: temporary(localFiles, dirs[1]) }
  await writeFile(task.source, 'keep')
  const runner = { path: 'C:\\DshVM\\runtime', tokenStamp: 'S-1-5-21-1234-5678-9999-1001 0 8192 0' }
  const stalled = async (target, command, input, signal) => {
    assert.ok(!command.includes(task.source))
    assert.ok(!input.includes(task.source))
    await sleep(2000, undefined, { signal })
  }
  const launch = windowsZip(host, runner, localFiles, new AbortController().signal, stalled, 40)
  await assert.rejects(
    launch(task, () => {}, { state: 'packing' }),
    /未返回进度/,
  )
  assert.deepEqual(await readdir(dirs[1]), [])
  assert.equal(await readFile(task.source, 'utf8'), 'keep')
})
