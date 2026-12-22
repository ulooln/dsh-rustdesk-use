import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { identifier, loadFile, partsOf, saveFile, sha256 } from './wire.mjs'
import { targetFor, request, openTunnel, rustdeskPeer } from './transport.mjs'
import { startManaged } from './managed.mjs'

function profile(t) {
  const { name, rustdeskId, port, user, identityFile, exchangeDir } = t
  const serverMode = t.serverMode ?? 'default'
  const extra = serverMode === 'custom' ? { server: t.server, publicKey: t.publicKey } : {}
  return targetFor({ [name]: { rustdeskId, port, user, identityFile, exchangeDir, serverMode, ...extra } }, name)
}

export function createWorkspace(home, { send = request, tunnel = openTunnel, manage = startManaged } = {}) {
  const file = join(home, 'targets.json')
  const links = new Map()
  const pending = new Map()
  const shutdown = new AbortController()
  let queue = Promise.resolve()

  async function read() {
    try { return JSON.parse(await readFile(file, 'utf8')) }
    catch (err) { if (err.code === 'ENOENT') return {}; throw err }
  }

  function detach(id) {
    pending.get(id)?.abort.abort()
    const link = links.get(id)
    link?.abort.abort()
    link?.managed?.close()
    links.delete(id)
  }

  async function change(key, value, createOnly) {
    const targets = await read()
    if (value) {
      if (createOnly && Object.hasOwn(targets, key)) throw new Error('主机别名已存在，请换一个别名')
      const { name, ...details } = profile(value)
      if (Object.entries(targets).some(([k, t]) => k !== name && t.port === details.port))
        throw new Error('本地端口已分配给其它主机')
      targets[name] = details
    } else delete targets[key]
    await mkdir(home, { recursive: true, mode: 0o700 })
    const tmp = file + '.' + randomUUID() + '.tmp'
    await writeFile(tmp, JSON.stringify(targets, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    await rename(tmp, file)
    for (const [id, link] of links) if (link.target.name === key) detach(id)
    for (const [id, link] of pending) if (link.target.name === key) detach(id)
  }

  function status(id) {
    const l = links.get(id)
    if (!l) return null
    const { name, port, exchangeDir } = l.target
    return { name, port, exchangeDir, project: l.project, hostname: l.machine.hostname,
      windows: l.machine.release, arch: l.machine.arch, root: l.machine.root,
      automatic: !!l.managed, verifiedAt: l.verifiedAt, lastError: l.lastError, lastJob: l.lastJob }
  }

  async function connect(id, target, body, signal) {
    if (!id) throw new Error('请先打开一个 dsh 对话')
    if (links.has(id) || pending.has(id)) throw new Error('当前对话已连接或正在连接')
    const project = identifier(body.project)
    const automatic = body.action === 'auto'
    const portInUse = l => l.target.port === target.port && (automatic || l.automatic)
    if ([...links.values(), ...pending.values()].some(portInUse))
      throw new Error('该端口正由另一个对话使用，请先断开或使用另一个主机配置。')
    const abort = new AbortController()
    const link = { target, project, abort, automatic }
    pending.set(id, link)
    const combined = AbortSignal.any([signal, abort.signal, AbortSignal.timeout(130000)])
    let managed
    try {
      if (automatic) {
        const start = manage(home, target, body.password, combined)
        delete body.password
        managed = await start
      }
      const sessionSignal = managed ? AbortSignal.any([combined, managed.signal]) : combined
      sessionSignal.throwIfAborted()
      let reply
      try { reply = await send(target, { op: 'open', project }, undefined, sessionSignal) }
      catch (err) {
        if (!managed) throw err
        if (/Host key verification failed|HOST IDENTIFICATION HAS CHANGED|No .* host key is known/i.test(err.message))
          throw new Error('SSH 主机公钥未登记或已变化，请核对 known_hosts 中的 dsh-vm-' + target.name + '。')
        if (/Permission denied|Identity file|Load key/i.test(err.message))
          throw new Error('SSH 身份验证失败，请检查 Windows 账户、SSH 私钥和授权公钥。')
        throw new Error(managed.error())
      }
      const meta = reply.meta
      if (meta.state !== 'ready' || meta.os !== 'Windows') throw new Error(meta.message || 'Windows 验证失败')
      const current = targetFor(await read(), target.name)
      if (JSON.stringify(profile(current)) !== JSON.stringify(profile(target))) throw new Error('主机配置已变化，请刷新')
      sessionSignal.throwIfAborted()
      Object.assign(link, { managed, machine: meta, verifiedAt: Date.now() })
      managed?.signal.addEventListener('abort', () => {
        link.lastError = managed.error()
        abort.abort()
      }, { once: true })
      links.set(id, link)
    } catch (err) {
      managed?.close()
      throw err
    } finally {
      delete body.password
      pending.delete(id)
    }
  }

  async function ui(body, signal) {
    const { action, sessionId: id } = body
    if (id != null && (typeof id !== 'string' || id.length > 256)) throw new Error('无效会话')
    const result = {}
    if (action === 'save' || action === 'remove') {
      const key = identifier(body.host?.name)
      const work = queue.then(() => change(key, action === 'save' ? body.host : null, body.createOnly))
      queue = work.catch(() => {})
      await work
    } else if (action === 'disconnect') {
      detach(id)
    } else if (action === 'connect' || action === 'auto' || action === 'tunnel') {
      const target = targetFor(await read(), body.name)
      const combined = AbortSignal.any([signal, shutdown.signal])
      if (action === 'tunnel') {
        result.tunnel = await tunnel(target, combined)
      } else {
        await connect(id, target, body, combined)
      }
    } else if (action !== 'list') throw new Error('未知操作')
    const table = await read()
    return { ...result, defaults: { user: 'dshtest', identityFile: join(homedir(), '.ssh', 'dsh_vm'),
      exchangeDir: join(homedir(), 'vm-exchange') }, hosts: Object.keys(table).map(k => {
      const t = profile(targetFor(table, k))
      return { ...t, peer: rustdeskPeer(t) }
    }), active: status(id) }
  }

  async function tool(op, args, exec, approval) {
    const id = exec.agent?.session?.id
    const l = links.get(id)
    if (!l) throw new Error('此对话没有绑定 Windows。请从左侧栏的「Windows 主机」连接，禁止改为在本机执行。')
    if (op === 'status' && !args.job) return status(id)
    if (l.abort.signal.aborted) throw new Error('自动隧道已关闭，请断开后重新连接。')
    const { target: t, project } = l
    const signal = AbortSignal.any([exec.signal, l.abort.signal, shutdown.signal])
    const meta = { op, project }
    let detail, data
    if (op === 'exec') {
      if (typeof args.command !== 'string' || !args.command.trim() || args.command.length > 6000)
        throw new Error('请提供 1–6000 字符的 PowerShell 命令')
      const seconds = args.seconds ?? 120
      if (!Number.isInteger(seconds) || seconds < 1 || seconds > 900) throw new Error('超时范围为 1–900 秒')
      Object.assign(meta, { command: args.command, seconds, job: randomUUID() })
      detail = '执行 PowerShell，最长 ' + seconds + ' 秒。任务 ' + meta.job + '\n' + args.command
    } else if (op === 'status') {
      meta.job = identifier(args.job)
      detail = '读取 Windows 任务结果 ' + meta.job
    } else if (op === 'push' || op === 'pull') {
      partsOf(args.local)
      const [top] = partsOf(args.remote)
      if (top.toLowerCase() === '_dsh_results') throw new Error('任务记录目录保留给 vm_status')
      meta.remote = args.remote
      const local = join(t.exchangeDir, args.local)
      if (op === 'push') {
        meta.replace = args.replace === true
        detail = (meta.replace ? '上传并允许覆盖 ' : '上传 ') + local + ' → ' + args.remote
      } else detail = '下载 ' + args.remote + ' → ' + local + '（仅新建）'
    } else throw new Error('未知工具')
    const reason = 'Windows ' + t.name + ' · ' + l.machine.hostname + ' · ' + l.machine.root + '\n' + detail
    const decision = await approval.request({ agent: exec.agent, toolName: 'vm_' + op,
      callId: exec.callId, signal, reason })
    if (decision !== 'allowed-once') throw new Error('未批准，本次操作未执行')
    signal.throwIfAborted()
    if (op === 'push') data = await loadFile(t.exchangeDir, args.local)
    if (op === 'exec') l.lastJob = meta.job
    let reply
    try {
      signal.throwIfAborted()
      reply = await send(t, meta, data, signal)
      signal.throwIfAborted()
      l.verifiedAt = Date.now()
      l.lastError = undefined
    } catch (err) {
      l.lastError = err.message
      const note = op === 'exec' ? '，任务结果未知，请先用 vm_status 查询 ' + meta.job + '，勿自动重试' : ''
      throw new Error(err.message + note)
    }
    const { v, bytes, sha256: digest, ...res } = reply.meta
    if (res.state === 'error') throw new Error(res.message)
    if (op === 'pull') {
      if (res.state !== 'downloaded' || res.file !== args.remote) throw new Error('文件响应不匹配')
      await saveFile(t.exchangeDir, args.local, reply.data)
      return { ...res, local: args.local, bytes, sha256: digest }
    }
    if (op === 'push' && (res.state !== 'uploaded' || res.fileSha256 !== sha256(data)))
      throw new Error('Windows 接收文件校验失败')
    return res
  }

  return { ui, tool, dispose() {
    shutdown.abort()
    for (const id of links.keys()) detach(id)
    for (const id of pending.keys()) detach(id)
  } }
}
