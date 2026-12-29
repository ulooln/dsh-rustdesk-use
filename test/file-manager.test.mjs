import assert from 'node:assert/strict'
import test from 'node:test'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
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
    ['a', 'child', 'other'].map((id) => [id, { id, header: id === 'child' ? { origin: 'subagent' } : {} }]),
  )
  const workspaceRegistry = registry(['a', 'child'], ['other'])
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
  const { ticket, page } = await ui('fileOpen', scope)
  assert.match(page, /传输队列/)
  assert.doesNotMatch(page, /模拟数据|SDK-Windows.zip|skyer@/)
  const args = { ...scope, ticket, request: { op: 'list', side: 0, path: dirs[0] } }
  await assert.rejects(ui('fileRequest', { ...args, ticket: 'bad' }))
  assert.equal((await ui('fileRequest', args)).entries.length, 0)
  assert.ok(!JSON.stringify(await ui('list')).includes(ticket))
  await ui('disconnect', scope)
  await ui('connect', { name: 'test', project: 'demo' })
  await assert.rejects(ui('fileRequest', args))
})
