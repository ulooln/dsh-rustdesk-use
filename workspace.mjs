import { mkdir, readFile, realpath, rename, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, sep, win32 } from 'node:path'
import { homedir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { textOperation } from './text-tools.mjs'
import { identifier, loadFile, partsOf, saveFile, sha256 } from './wire.mjs'
import { targetFor, openTunnel, rustdeskPeer, loginUser } from './transport.mjs'
import { createTransport, runnerDirectory } from './deploy.mjs'
import { loginIdentity, setupLogin } from './login.mjs'
import { startManaged } from './managed.mjs'
import { createHostKeys, hostAlias } from './hostkey.mjs'
import { errorWithDiagnostic } from './diagnostic.mjs'
import { connectionAccess } from './access.mjs'
import { computerAction } from './desktop-channel.mjs'
import { pairDesktop } from './desktop-host.mjs'
import { desktopKit, kitVersion } from './desktop-kit.mjs'

// Older SSH runners and desktop helpers return Node filesystem errors as
// strings. Normalize them on the host as well as local filesystem failures.
function toolMessage(op, message) {
  const job = op === 'status' || op === 'process'
  const code = /^(E[A-Z0-9]+)(?::|$)/.exec(message)?.[1]
  if (code==='ENOENT') return job
    ? '当前账户的工作区中找不到该任务记录，请核对任务 ID 和运行模式。'
    : '文件或目录不存在，请核对相对路径。'
  if (code==='EEXIST') {
    if (op==='pull') return '本地目标文件已存在，请换一个新文件名。（EEXIST）'
    if (op==='push') return '远程目标文件已存在。确认需要覆盖后再设置 replace=true。（EEXIST）'
    return '文件已存在。请先用 vm_read 读取，再提供 expectedSha256 更新。（EEXIST）'
  }
  if (code==='EACCES' || code==='EPERM') return '没有访问文件或目录的权限。'
  if (code==='EBUSY') return '文件正在使用，请稍后重试。'
  if (code==='ENOSPC') return '目标磁盘空间不足。'
  if (code==='EISDIR' || message==='Only regular files can be transferred') return '只能传输普通文件，请勿选择目录或链接。'
  if (code==='ENOTDIR' || message==='Directory link or invalid directory' || message==='Invalid base directory')
    return '路径中含有链接或无效目录，请核对工作区路径。'
  if (message==='Linked file or file over 64 MiB') return '文件含有硬链接或超过 64 MiB，无法传输。'
  if (message==='File over 64 MiB') return '文件超过传输上限 64 MiB。'
  if (message==='File changed during transfer') return '文件在传输期间已变化，请重新检查。'
  if (message==='Invalid file path' || message.startsWith('Use a relative file path'))
    return '请使用以 / 分隔的相对文件路径，不得包含上级目录、设备名或非法字符。'
  if (code && /, (?:lstat|stat|mkdir|open|read|write|unlink|rename|realpath|scandir)\b/.test(message))
    return '文件操作失败，请检查路径和权限。（' + code + '）'
  return message
}

// Windows PowerShell can print the entire -Command argument for Write-Error.
// Match the runner's exact framing, including on reads of older job records.
// Keep the original stream byte count, truncation flag and unrelated stderr.
function compactStderr(stderr) {
  const raw = stderr?.text
  if (typeof raw !== 'string' || !raw.includes('WriteErrorException')) return stderr
  const head = /\$ErrorActionPreference = 'Stop'\r?\n\[Console\]::OutputEncoding = \[Text\.UTF8Encoding\]::new\(\$false\)\r?\n\$OutputEncoding = \[Console\]::OutputEncoding\r?\n\$global:LASTEXITCODE = 0\r?\n/.exec(raw)
  if (!head) return stderr
  const tail = /(?:\r?\n)if \(-not \$\?\) \{ if \(\$LASTEXITCODE -ne 0\) \{ exit \$LASTEXITCODE \}; exit 1 \}\r?\nexit 0\s*:\s*/g
  tail.lastIndex = head.index + head[0].length
  if (!tail.exec(raw)) return stderr
  const body = raw.slice(tail.lastIndex)
  const detail = body.replace(/\r?\n[^\r\n]*\r?\n\+ [^\r\n]*\r?\n\+ [~ \t]+\r?\n\s*\+ CategoryInfo[^\n]*\n\s*\+ FullyQualifiedErrorId\s*:\s*Microsoft\.PowerShell\.Commands\.WriteErrorException\s*$/,'')
  return {...stderr,text:raw.slice(0,head.index) + 'Write-Error: ' + detail.trimEnd() + '\n'}
}

function inside(root, path) {
  const child = relative(root, path)
  return !isAbsolute(child) && child !== '..' && !child.startsWith('..' + sep)
}

function profile(t) {
  const { name, rustdeskId, port, user, identityFile, exchangeDir } = t
  const serverMode = t.serverMode ?? 'default'
  const extra = serverMode === 'custom' ? { server: t.server, publicKey: t.publicKey } : {}
  const runnerDir = runnerDirectory(t.runnerDir)
  const runtimeSource = t.runtimeSource ?? 'ssh'
  if (!['ssh', 'windows'].includes(runtimeSource)) throw new Error('请选择有效的运行时来源。')
  return targetFor({ [name]: { rustdeskId, port, user, identityFile, exchangeDir, runnerDir, runtimeSource, serverMode,
    ...(t.desktopSetup === false && { desktopSetup:false }), ...extra } }, name)
}

export function createWorkspace(home, { send = createTransport(home), tunnel = openTunnel, manage = startManaged,
  hostKeys = createHostKeys(), trustTimeout = 120000, enroll = setupLogin, pair = pairDesktop, prepareKit, computerUse, workspaceRegistry, sessions, policyOf } = {}) {
  const file = join(home, 'targets.json')
  const links = new Map()
  const pending = new Map()
  const shutdown = new AbortController()
  let queue = Promise.resolve()

  // Take identity only from DSH. A conversation id is a lookup hint, never
  // a connection key. Detached side chats need not appear in the sidebar.
  async function workspaceOf(sessionId, session) {
    if (!sessionId || !workspaceRegistry) return
    const workspaces = workspaceRegistry.list()
    const visited = new Set()
    while (sessionId && !visited.has(sessionId)) {
      visited.add(sessionId)
      const matches = workspaces.filter(w => w.sessionIds.includes(sessionId))
      if (matches.length > 1) throw new Error('无法唯一确定 dsh 工作区，请检查会话归属。')
      if (matches.length) return matches[0]
      const header = session?.header ?? sessions?.get(sessionId)?.header
      if (header?.cwd) {
        if (!isAbsolute(header.cwd)) return
        try { return await workspaceRegistry.resolveByPath(header.cwd) }
        catch (err) {
          if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return
          throw err
        }
      }
      // Only a DSH child without its own directory may inherit its parent.
      if (header?.origin !== 'subagent') return
      sessionId = header.parentSession
      session = undefined
    }
  }

  function pruneRemovedWorkspaces() {
    for (const id of [...links.keys(), ...pending.keys()]) {
      if (!workspaceRegistry.get(id)) detach(id)
    }
  }

  // Keep telemetry on the pending connection only. Never expose link.target,
  // prompts, tokens, SSH output or the connection request to progress readers.
  function connectionProgress(id, sessionId) {
    const link = pending.get(id)
    if (!link?.progress || (link.waiting && link.initiator === sessionId)) return null
    const now = performance.now()
    return { ...(link.waiting ? { stage: 'confirm' } : link.progress), elapsed: Math.floor(now - link.started),
      quiet: Math.floor(now - link.updated), retry: !!link.retry }
  }

  function serialize(fn) {
    const work = queue.then(fn)
    queue = work.catch(() => {})
    return work
  }

  async function read() {
    try { return JSON.parse(await readFile(file, 'utf8')) }
    catch (err) { if (err.code === 'ENOENT') return {}; throw err }
  }

  function stopWaiting(link) {
    if (!link.waiting) return
    clearTimeout(link.waiting.timer)
    link.managed?.signal.removeEventListener('abort', link.waiting.cancel)
    delete link.waiting
  }

  function discard(id, link) {
    link.waiting?.candidate?.exchange?.cancel()
    stopWaiting(link)
    if (pending.get(id) === link) pending.delete(id)
    link.abort.abort()
    link.managed?.close()
  }

  function detach(id) {
    const attempt = pending.get(id)
    if (attempt) discard(id, attempt)
    const link = links.get(id)
    link?.abort.abort()
    link?.managed?.close()
    links.delete(id)
  }

  function connectionError(link, err, message = err.message) {
    const tunnel = link.managed?.diagnostic?.()
    const log = [tunnel && '[rdcli]\n' + tunnel.slice(-2100), err.diagnostic].filter(Boolean)
    return errorWithDiagnostic(message, log.join('\n'))
  }

  async function change(key, value, createOnly, workspaceId, keep) {
    const targets = await read()
    for (const [id, link] of [...links, ...pending]) {
      if (id !== workspaceId && link.target.name === key)
        throw new Error('其他 dsh 工作区正在使用此主机，请先在该工作区断开再修改配置。')
    }
    if (value) {
      if (createOnly && Object.hasOwn(targets, key)) throw new Error('主机别名已存在，请换一个别名')
      const { name, ...details } = profile(value)
      if (Object.entries(targets).some(([k, t]) => k !== name && t.port === details.port))
        throw new Error('本地端口已分配给其它主机')
      // A profile edit round-trips the old path. Only follow a managed key
      // to the new SSH identity. Explicitly supplied private keys stay put.
      const previous = Object.hasOwn(targets, name) && targets[name]
      if (previous && details.identityFile === previous.identityFile &&
          previous.identityFile === loginIdentity(home, { ...previous, name })) {
        details.identityFile = loginIdentity(home, { ...details, name })
      }
      targets[name] = details
    } else delete targets[key]
    await mkdir(home, { recursive: true, mode: 0o700 })
    const tmp = file + '.' + randomUUID() + '.tmp'
    await writeFile(tmp, JSON.stringify(targets, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    await rename(tmp, file)
    for (const [id, link] of links) if (link.target.name === key) detach(id)
    for (const [id, link] of pending) if (link.target.name === key && link !== keep) detach(id)
  }

  function status(id, session, sidebar = false) {
    const l = links.get(id)
    if (!l) return null
    const { name, port, exchangeDir } = l.target
    const desktop = l.desktop
    const offline = l.abort.signal.aborted || !!desktop?.signal.aborted
    const mode = desktop ? 'full' : 'lite'
    const workspaceSandbox = !offline && (!desktop || desktop.machine.workspaceExec === true)
    const access = l.access.describe(session, sidebar)
    if (offline) {
      access.effect = 'blocked'
      access.message = '交互桌面已断开，请重新配对或明确切回精简模式。'
      access.canGrant = false
      if (!desktop) access.message = '连接已关闭，请重新连接。'
    } else if (desktop && access.effect === 'workspace' && !workspaceSandbox) {
      access.message = (desktop.machine.sandboxIssue || '当前助手没有可用的写入沙箱。') +
        '工作区文件工具可用，受限命令将停止。'
    }
    return { name, port, exchangeDir, project: l.project, hostname: l.machine.hostname, runner: l.runner,
      mode, user:desktop?.machine.user ?? l.target.user, kitVersion,
      sshUser:l.target.user, sshRoot:l.machine.root,
      capabilities: { commands:!offline, files:!offline, jobs:!offline, workspaceSandbox,
        interactive:!!desktop && !offline, computerUse:!!computerUse && desktop?.machine.computerUse===true && !offline,
        commandsWhenLocked:!offline && (!desktop || desktop.machine.commandsWhenLocked === true),
        commandsWithoutLogin:!offline && !desktop },
      access, execution: desktop ? 'desktop' : 'ssh',
      ...(desktop ? { desktop: { ...desktop.machine, connected: !offline,
        sharedWorkspace: !!l.machine.root && win32.relative(l.machine.root, desktop.machine.root) === '' } } : {}),
      windows: l.machine.release, arch: l.machine.arch, root: desktop?.machine.root ?? l.machine.root,
      automatic: !!l.managed, verifiedAt: l.verifiedAt, lastError: l.lastError,
      ...(sidebar && l.helperSetup && {helperSetup:l.helperSetup}),
      ...(sidebar && l.lastDiagnostic ? { lastDiagnostic: l.lastDiagnostic } : {}), lastJob: l.lastJob }
  }

  async function checkTarget(target) {
    const current = targetFor(await read(), target.name)
    if (JSON.stringify(profile(current)) !== JSON.stringify(profile(target))) throw new Error('主机配置已变化，请刷新')
  }

  async function challenge(id, link, signal, type, candidate, display) {
    const { target } = link
    const shown = display ?? target
    await checkTarget(target)
    signal.throwIfAborted()
    const token = randomUUID()
    const cancel = () => discard(id, link)
    const timer = setTimeout(cancel, trustTimeout)
    timer.unref()
    link.waiting = { type, token, candidate, cancel, timer, deadline: Date.now() + trustTimeout }
    link.managed?.signal.addEventListener('abort', cancel, { once: true })
    const common = { token, name: target.name, rustdeskId: target.rustdeskId, expiresIn: trustTimeout }
    if (type === 'login') return { login: { ...common, user: shown.user } }
    if (type === 'repairKeys') {
      const {file, users, inherited} = candidate.exchange.review
      return { repairKeys: { ...common, user:shown.user, file, users, inherited } }
    }
    if (type === 'admin') return { admin: { ...common, user: shown.user } }
    return { trust: { ...common, alias: candidate.alias, kind: candidate.kind, fingerprint: candidate.fingerprint } }
  }

  function pairingRecord(link) {
    const {name,user,rustdeskId,server} = link.target
    const key = sha256(JSON.stringify([name,user,rustdeskId,server,link.machine.hostname]))
    return join(home,'desktop-'+key+'.version')
  }

  async function ensureKit(link, signal) {
    if (!prepareKit || link.target.desktopSetup === false) return
    const timeout = AbortSignal.timeout(90000)
    const combined = AbortSignal.any([signal,link.abort.signal,timeout])
    try {
      const lastPaired = (await readFile(pairingRecord(link),'utf8').catch(()=> '')).trim()
      const setup = await prepareKit(link.target,link.runner,combined,link.report)
      if (/^\d{1,6}\.\d{1,6}\.\d{1,6}(?:-beta\.\d{1,6})?$/.test(lastPaired)) setup.lastPaired = lastPaired
      combined.throwIfAborted()
      return setup
    } catch (err) {
      signal.throwIfAborted()
      link.abort.signal.throwIfAborted()
      return {state:'error',message:timeout.aborted ? '桌面助手准备超时，精简模式可用。'
        : err.userMessage || '桌面助手准备失败，请检查 SSH 连接和运行器目录的读写权限。精简模式可用。'}
    }
  }

  async function openSession(id, link, signal, firstAttempt, configured) {
    const { project, managed, abort } = link
    const target = configured ?? link.target
    signal.throwIfAborted()
    let reply
    link.report('ssh')
    try { reply = await send(target, { op: 'open', project }, undefined, signal, undefined, link.report) }
    catch (err) {
      const fail = message => connectionError(link, err, message)
      if (err.remoteCommand || err.sshSession) throw fail()
      const detail = err.diagnostic || err.message
      if (firstAttempt && err.unknownKey) {
        link.report('fingerprint')
        const candidate = await hostKeys.inspect(target, err.unknownKey, signal)
        return challenge(id, link, signal, 'trust', candidate)
      }
      if (/HOST IDENTIFICATION HAS CHANGED|REVOKED|Offending .*key/i.test(detail))
        throw fail('SSH 主机公钥已变化或被撤销，已停止连接。请核对 ' + hostAlias(target) + ' 的指纹，原记录已保留。')
      if (/Host key verification failed|No .* host key is known/i.test(detail))
        throw fail('SSH 主机公钥验证失败，请核对 known_hosts 中的 ' + hostAlias(target) + '。')
      if (err.loginMethods) {
        if (configured) throw fail('Windows 已收到公钥，但密钥登录验证失败。请核对账户和 authorized_keys 的权限。')
        if (!err.loginMethods.includes('password'))
          throw fail('SSH 服务未提供密码登录，无法自动配置密钥。请核对 Windows 普通账户和 OpenSSH 的登录方式。')
        if (!err.loginMethods.includes('publickey'))
          throw fail('SSH 服务未提供公钥登录，无法配置后续免密登录。')
        return challenge(id, link, signal, 'login')
      }
      if (/Permission denied|Load key/i.test(detail))
        throw fail('SSH 身份验证失败，请检查 Windows 账户、SSH 私钥和授权公钥。')
      throw fail(managed?.error?.() || err.message)
    }
    const meta = reply.meta
    if (meta.state !== 'ready' || meta.os !== 'Windows') throw new Error(meta.message || 'Windows 验证失败')
    if (configured) {
      await serialize(async () => {
        await checkTarget(link.target)
        signal.throwIfAborted()
        await change(target.name, target, false, id, link)
        link.target = target
      })
    } else await checkTarget(target)
    signal.throwIfAborted()
    Object.assign(link, { machine: meta, runner: reply.runner, verifiedAt: Date.now(),
      access: connectionAccess(sessions, policyOf, abort.signal) })
    link.helperSetup = await ensureKit(link,signal)
    signal.throwIfAborted()
    abort.signal.addEventListener('abort', () => link.desktop?.close(), { once: true })
    managed?.signal.addEventListener('abort', () => {
      link.lastError = managed.error()
      link.lastDiagnostic = managed.diagnostic?.()
      abort.abort()
    }, { once: true })
    pending.delete(id)
    delete link.initiator
    delete link.report
    delete link.progress
    links.set(id, link)
  }

  async function connect(id, target, body, signal) {
    if (!id) throw new Error('请先在 dsh 工作区中打开一个对话。')
    if (links.has(id) || pending.has(id)) throw new Error('当前 dsh 工作区已连接或正在连接。')
    const project = identifier(body.project)
    const automatic = body.action === 'auto'
    const portInUse = l => l.target.port === target.port && (automatic || l.automatic)
    if ([...links.values(), ...pending.values()].some(portInUse))
      throw new Error('该端口正由另一个 dsh 工作区使用，请先断开或使用另一个主机配置。')
    const abort = new AbortController()
    const link = { target, project, abort, automatic, initiator: body.sessionId, started: performance.now() }
    link.report = (stage, { file, bytes, total, offset, attempt, full, alternate } = {}) => {
      if (pending.get(id) !== link || abort.signal.aborted) return
      if (stage === 'retry') link.retry = true
      link.updated = performance.now()
      link.progress = { stage, file, bytes, total, offset }
      if (stage === 'windowsDownload') Object.assign(link.progress, { attempt, full })
      if (alternate) link.progress.alternate = true
    }
    pending.set(id, link)
    const combined = AbortSignal.any([signal, abort.signal, AbortSignal.timeout(600000)])
    try {
      if (automatic) {
        link.report('tunnel')
        const start = manage(home, target, body.password, combined, { report: link.report })
        delete body.password
        link.managed = await start
      }
      const sessionSignal = link.managed ? AbortSignal.any([combined, link.managed.signal]) : combined
      return await openSession(id, link, sessionSignal, true)
    } catch (err) {
      discard(id, link)
      throw err
    } finally {
      delete body.password
    }
  }

  async function decide(id, body, signal) {
    let password = body.windowsPassword
    delete body.windowsPassword
    const link = pending.get(id)
    const waiting = link?.waiting
    const expectedAction = waiting?.type === 'admin' ? 'adminLogin' : waiting?.type
    if (!waiting || link.initiator !== body.sessionId || waiting.token !== body.token ||
        (body.action !== 'cancelTrust' && body.action !== expectedAction))
      throw new Error('本次确认已失效，请重新连接。')
    if (body.action === 'cancelTrust') return discard(id, link)
    stopWaiting(link) // Consume before awaiting anything, including another confirmation.
    link.report(waiting.type === 'trust' ? 'trust' : 'login')
    try {
      if (Date.now() >= waiting.deadline) throw new Error('本次确认已超时，请重新连接。')
      const combined = AbortSignal.any([signal, shutdown.signal, link.abort.signal,
        link.managed?.signal ?? signal, AbortSignal.timeout(600000)])
      if (waiting.type === 'repairKeys') {
        const {target,exchange} = waiting.candidate
        await checkTarget(link.target)
        combined.throwIfAborted()
        link.report('repairKeys')
        const identityFile = await exchange.confirm(combined)
        combined.throwIfAborted()
        return await openSession(id, link, combined, false, profile({...target,identityFile}))
      }
      if (waiting.type === 'login' || waiting.type === 'admin') {
        await checkTarget(link.target)
        combined.throwIfAborted()
        const target = { ...link.target, user: loginUser(body.user) }
        const setup = enroll(home, target, password, combined, { allowAdmin: waiting.type === 'admin' })
        password = undefined
        try {
          const result = await setup
          if (result?.review) {
            try {
              return await challenge(id, link, combined, 'repairKeys', {target,exchange:result}, target)
            } catch (err) { result.cancel(); throw err }
          }
          target.identityFile = result
        } catch (err) {
          if (err.adminAccount && waiting.type === 'login') return challenge(id, link, signal, 'admin', undefined, target)
          throw err
        }
        combined.throwIfAborted()
        return await openSession(id, link, combined, false, profile(target))
      }
      await serialize(async () => {
        await checkTarget(link.target)
        combined.throwIfAborted()
        await hostKeys.save(link.target, waiting.candidate, combined)
      })
      return await openSession(id, link, combined, false)
    } catch (err) {
      if (waiting.type === 'repairKeys') waiting.candidate.exchange.cancel()
      discard(id, link)
      throw err
    }
  }

  async function switchExecution(id, link, body, signal) {
    const {sessionId, revision, scope} = body
    // Accept the previous sidebar's request names without exposing a second tool set.
    const mode = body.mode === 'desktop' ? 'full' : body.mode === 'ssh' ? 'lite' : body.mode
    const caller = sessions?.get(sessionId)
    const code = body.code
    delete body.code
    function check() {
      const access = link.access.describe(caller, true)
      if (link !== links.get(id) || link.abort.signal.aborted || scope !== 'workspace' ||
          !caller || sessions.get(sessionId) !== caller || caller.header?.origin === 'subagent' ||
          access.revision !== revision) throw new Error('连接已变化，请刷新状态后重新选择执行环境。')
      if ((mode === 'full' || mode === 'replace') && !access.canWorkspace)
        throw new Error('请从使用「完全权限」或「工作区内修改」的主对话配对交互桌面。')
    }
    check()
    if (link.pairing) throw new Error('正在配对交互桌面，请稍候。')
    if (mode === 'replace') {
      if (!link.desktop || link.desktop.signal.aborted) throw new Error('桌面配对已变化，请刷新状态。')
      // Keep the disconnected desktop as a blocking target while the user
      // changes Windows sessions. Only an explicit lite selection enables SSH.
      link.desktop.close()
      return
    }
    let desktop
    if (mode === 'full') {
      if (link.desktop && !link.desktop.signal.aborted) throw new Error('请先断开已配对的交互桌面。')
      const combined = AbortSignal.any([signal, link.abort.signal, AbortSignal.timeout(45000)])
      link.pairing = true
      try {
        desktop = await pair(link.target, link.project, code, combined)
        if ((await workspaceOf(sessionId))?.id !== id) throw new Error('dsh 工作区已变化。')
        combined.throwIfAborted()
        check()
        if (desktop.signal.aborted || desktop.machine.hostname !== link.machine.hostname)
          throw new Error('交互桌面已断开或主机名与 SSH 主机不一致。')
      } catch (err) {
        desktop?.close()
        throw err
      } finally { link.pairing = false }
    } else if (mode !== 'lite' || !link.desktop) throw new Error('无效的执行环境选择。')
    const old = link.desktop
    link.desktop = desktop
    old?.close()
    function resetTarget() {
      if (link.desktop !== desktop) return
      link.access.retarget()
      link.jobs = new Map()
      link.lastJob = link.lastError = link.lastDiagnostic = undefined
    }
    desktop?.signal.addEventListener('abort', resetTarget, {once:true})
    resetTarget()
    if (desktop?.machine.helperVersion && link.helperSetup) {
      const version = desktop.machine.helperVersion
      link.helperSetup.lastPaired = version
      const path = pairingRecord(link), tmp = path+'.'+randomUUID()+'.tmp'
      try {
        await writeFile(tmp,version,{flag:'wx',mode:0o600})
        await rename(tmp,path)
      } catch { /* Last paired version is only a hint and never a permission. */ }
    }
  }

  // A ticket serves only our static helper package. Keep it out of status,
  // chat tools and persisted settings. A newer request invalidates the old link.
  function takeKit(ticket) {
    if (typeof ticket !== 'string' || !ticket) return
    pruneRemovedWorkspaces()
    for (const link of links.values()) {
      if (link.download?.ticket !== ticket) continue
      const download = link.download
      delete link.download
      if (!link.abort.signal.aborted && download.expires > Date.now() &&
          link.access.describe(undefined,true).revision === download.revision) return download.kit
    }
  }

  async function helperPackage(id, link, body, signal) {
    const session = sessions?.get(body.sessionId)
    const desktop = link.desktop
    const transfer = body.action === 'sendKit'
    function check() {
      signal.throwIfAborted()
      const access = link.access.describe(session,true)
      if (!session || session.id !== body.sessionId || !access.canWorkspace ||
          body.scope !== 'workspace' || body.revision !== access.revision ||
          links.get(id) !== link || link.abort.signal.aborted || link.pairing || desktop !== link.desktop)
        throw new Error('连接或权限已变化，请刷新后从主对话重新操作。')
      if (transfer && (desktop?.signal.aborted || !['workspace','authorized'].includes(access.effect)))
        throw new Error('当前不能向 Windows 工作区写入。请检查连接和工作区权限，或下载助手包。')
    }
    check()
    const kit = await desktopKit()
    async function guard() {
      if ((await workspaceOf(body.sessionId,session))?.id !== id || sessions.get(body.sessionId) !== session)
        throw new Error('工作区已变化，请刷新。')
      check()
    }
    await guard()
    const { filename, sha256:digest, version } = kit
    const info = { filename, sha256:digest, version }
    if (!transfer) {
      const ticket = randomUUID()
      link.download = {kit,ticket,expires:Date.now()+300000,revision:body.revision}
      return {...info,ticket}
    }

    // User-initiated file transfer only. Fixed name and bytes, no remote execution.
    const combined = AbortSignal.any([signal,link.abort.signal,shutdown.signal])
    const root = desktop?.machine.root ?? link.machine.root
    const remote = filename.replace(/\.zip$/, '-' + digest.slice(0,12) + '.zip')
    const request = async (op,bytes) => {
      await guard()
      const meta = {op,project:link.project,remote,replace:false}
      const reply = desktop ? await desktop.request(meta,bytes,combined)
        : await send(link.target,meta,bytes,combined,link.runner,undefined,guard)
      await guard()
      if (reply.meta.state === 'error') throw new Error(reply.meta.message)
      return reply
    }
    let reused = false
    try {
      const {meta} = await request('push',kit.bytes)
      if (meta.state !== 'uploaded' || meta.fileSha256 !== digest)
        throw new Error('助手包传输校验失败，未启动任何程序。')
    } catch (err) {
      if (!/\bEEXIST\b/.test(err.message)) throw err
      const {meta,data} = await request('pull')
      if (meta.state !== 'downloaded' || meta.file !== remote || !Buffer.isBuffer(data) || sha256(data)!==digest)
        throw new Error('Windows 工作区有同名文件且内容不同，已保留原文件。请下载助手包。')
      reused = true
    }
    return {...info,path:win32.join(root,remote),reused}
  }

  async function ui(body, signal) {
    const { action, sessionId } = body
    if (sessionId != null && (typeof sessionId !== 'string' || sessionId.length > 256)) throw new Error('无效会话')
    pruneRemovedWorkspaces()
    const workspace = await workspaceOf(sessionId)
    const id = workspace?.id
    if (action === 'progress') return { progress: connectionProgress(id, sessionId) }
    if (body.expectedWorkspaceId != null && body.expectedWorkspaceId !== id)
      throw new Error('dsh 工作区已变化，请刷新状态后重试。')
    const result = {}
    if (action === 'save' || action === 'remove') {
      const key = identifier(body.host?.name)
      await serialize(() => change(key, action === 'save' ? body.host : null, body.createOnly, id))
    } else if (action === 'trust' || action === 'login' || action === 'adminLogin' || action === 'repairKeys' || action === 'cancelTrust') {
      Object.assign(result, await decide(id, body, signal))
    } else if (action === 'checkKit') {
      const link = links.get(id)
      const caller = sessions?.get(sessionId)
      const revision = link?.access.describe(caller,true)
      if (!id || id !== body.expectedWorkspaceId || !link || link.abort.signal.aborted || !caller ||
          !revision.canWorkspace || revision.revision !== body.revision || body.scope !== 'workspace' ||
          link.checking || link.target.desktopSetup === false || !prepareKit)
        throw new Error('请在已连接的主对话刷新后重试。')
      link.checking = true
      try {
        const setup = await ensureKit(link,signal)
        if (links.get(id) !== link) throw new Error('连接已变化。')
        link.helperSetup = setup
      } finally { link.checking = false }
    } else if (action === 'kitLink' || action === 'sendKit') {
      const link = links.get(id)
      if (!id || id !== body.expectedWorkspaceId || !link) throw new Error('请在已连接的工作区重新操作。')
      return helperPackage(id,link,body,signal)
    } else if (action === 'access' || action === 'execution') {
      const link = links.get(id)
      if (!id || id !== body.expectedWorkspaceId || !link || link.abort.signal.aborted)
        throw new Error('连接已变化，请刷新状态后再设置远程操作权限。')
      if (action === 'execution') {
        await switchExecution(id, link, body, signal)
      } else {
        if (link.desktop?.signal.aborted) throw new Error('交互桌面已断开，请重新配对或切回精简模式。')
        if (['workspace', 'grant'].includes(body.setting) && link.target.runnerDir) {
          for (const root of [link.machine.root, link.desktop?.machine.root]) {
            if (!root) continue
            const rel = win32.relative(root, link.target.runnerDir)
            if (!win32.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..\\'))
              throw new Error('请先将 Windows 运行器目录移到 Windows 工作区之外，再设置工作区授权。')
          }
        }
        link.access.change(sessionId, body)
      }
    } else if (action === 'disconnect') {
      detach(id)
    } else if (action === 'connect' || action === 'auto' || action === 'tunnel') {
      const target = targetFor(await read(), body.name)
      const combined = AbortSignal.any([signal, shutdown.signal])
      if (action === 'tunnel') {
        result.tunnel = await tunnel(target, combined)
      } else {
        Object.assign(result, await connect(id, target, body, combined))
      }
    } else if (action !== 'list') throw new Error('未知操作')
    const table = await read()
    if (action === 'list' && connectionProgress(id, sessionId)) result.connecting = pending.get(id).target.name
    return { ...result, workspace: workspace ? { id, title: workspace.title, path: workspace.path } : null,
      defaults: { user: 'dshtest', identityFile: join(homedir(), '.ssh', 'dsh_vm'),
      exchangeDir: join(homedir(), 'vm-exchange') }, hosts: Object.keys(table).map(k => {
      const t = profile(targetFor(table, k))
      return { ...t, peer: rustdeskPeer(t) }
    }), active: status(id, sessions?.get(sessionId), true) }
  }

  async function tool(op, args, exec, approval) {
    try { return await executeTool(op,args,exec,approval) }
    catch (err) {
      if (typeof err?.message === 'string') {
        const message = toolMessage(op,err.message)
        if (message !== err.message) throw new Error(message)
      }
      throw err
    }
  }

  async function executeTool(op, args, exec, approval) {
    pruneRemovedWorkspaces()
    const session = exec.agent?.session
    const workspace = await workspaceOf(session?.id, session)
    const id = workspace?.id
    const l = links.get(id)
    if (!l) throw new Error('当前 dsh 工作区没有绑定远程主机。请从左侧栏的「RustDesk 连接」选择主机，禁止改为在本机执行。')
    if (op === 'status' && args.job === undefined) return status(id, session)
    if (l.abort.signal.aborted) throw new Error('自动隧道已关闭，请断开后重新连接。')
    const { target: t, project, desktop } = l
    if (l.pairing) throw new Error('交互桌面正在配对，请等待切换完成。')
    if (desktop?.signal.aborted) return {state:'blocked',reason:'desktop_disconnected',executed:false,
      message:'交互桌面已断开，请重新配对。未回退到 SSH。'}
    const signal = AbortSignal.any([exec.signal, l.abort.signal, shutdown.signal,
      ...(op==='computer_use' && desktop ? [desktop.signal] : [])])
    const meta = { op:op === 'process' ? 'status' : op, project }
    let detail, data, localDir, file, action, outside = false
    if (op === 'computer_use') {
      if (!desktop) return {state:'blocked',reason:'full_mode_required',executed:false,message:'Computer Use 需要配对完整模式。'}
      if (!computerUse || desktop.machine.computerUse!==true)
        return {state:'blocked',reason:'helper_update_required',executed:false,message:'请更新桌面助手并重新配对。'}
      if (args.method==='scroll' && ['appId','windowId','snapshotId','x','y','lines'].some(k=>args[k]==null))
        throw new Error('scroll 需要 appId、windowId、snapshotId、x、y、lines。请先截图，再提供滚动区域内的像素坐标。')
      action = computerAction(args)
      outside = true
      detail = 'Computer Use 在工作区范围外访问 Windows 桌面 · ' + action.method +
        (action.windowId ? ' · 窗口 ' + action.windowId : '')
    } else if (op === 'exec') {
      if (args.interactive !== undefined && typeof args.interactive !== 'boolean') throw new Error('interactive 必须是布尔值。')
      if (args.interactive && !desktop) return {state:'blocked',reason:'full_mode_required',executed:false,
        message:'此测试需要完整模式。请在运行模式中配对，未执行命令。'}
      if (typeof args.command !== 'string' || !args.command.trim() || args.command.length > 6000)
        throw new Error('请提供 1–6000 字符的 PowerShell 命令')
      const seconds = args.seconds ?? 120
      if (!Number.isInteger(seconds) || seconds < 1 || seconds > 900) throw new Error('超时范围为 1–900 秒')
      if (args.sandbox_permissions !== undefined || args.justification !== undefined) {
        if (args.sandbox_permissions !== 'require_escalated' || typeof args.justification !== 'string' ||
            !args.justification.trim() || args.justification.length > 500)
          throw new Error('区外操作请设置 sandbox_permissions 为 require_escalated，并填写 1–500 字的 justification。')
        outside = true
      }
      Object.assign(meta, { command: args.command, seconds, job: randomUUID() })
      detail = '执行 PowerShell，最长 ' + seconds + ' 秒。任务 ' + meta.job + '\n' + args.command
      if (desktop) meta.interactive = args.interactive === true
      if (args.interactive) {
        outside = true
        detail = '交互桌面测试将在写入沙箱外运行，可操作当前桌面。\n' + detail
      } else if (desktop && !outside && !desktop.machine.workspaceExec &&
          l.access.describe(session).effect === 'workspace') {
        return {state:'blocked',reason:'sandbox_unavailable',executed:false,
          message:(desktop.machine.sandboxIssue || '当前助手不能提供写入沙箱。') + '未执行，未放宽授权。'}
      }
      if (outside && args.justification) detail = '申请本次以 Windows 登录账户完整权限执行，不限制工作区。\n' + args.justification + '\n' + detail
    } else if (['read','search','write','apply_patch'].includes(op)) {
      file = textOperation(op,args)
      detail = file.detail
    } else if (op === 'process' && args.job === undefined) {
      detail = '查询当前工作区本次连接的任务列表'
    } else if (op === 'status' || op === 'process') {
      try { meta.job = identifier(args.job) }
      catch { throw new Error('任务 ID 无效，请使用 vm_exec 返回的任务 ID。') }
      detail = '读取 Windows 任务结果 ' + meta.job
    } else if (op === 'push' || op === 'pull') {
      partsOf(args.local)
      const [top] = partsOf(args.remote)
      if (top.toLowerCase() === '_dsh_results') throw new Error('任务记录目录保留给 vm_status')
      meta.remote = args.remote
      const base = args.localBase ?? 'exchange'
      if (!['exchange', 'workspace'].includes(base)) throw new Error('无效的本地文件目录。')
      // Both endpoints are owner-selected roots. Never resolve arbitrary model
      // input to decide scope. Pin the canonical base through approval and I/O.
      const access = l.access.describe(session)
      if (access.effect === 'blocked') throw new Error(access.message)
      if (base === 'workspace' || access.effect === 'workspace') {
        const root = await realpath(workspace.path)
        const cwd = policyOf?.(session)?.workspaceRoot ?? session.header?.cwd ?? workspace.path
        const boundary = await realpath(cwd)
        localDir = base === 'exchange' ? await realpath(t.exchangeDir) : root
        outside = !inside(root, localDir) || !inside(boundary, localDir)
      } else localDir = t.exchangeDir
      const local = join(localDir, args.local)
      if (op === 'push') {
        meta.replace = args.replace === true
        detail = (meta.replace ? '上传并允许覆盖 ' : '上传 ') + local + ' → ' + args.remote
      } else detail = '下载 ' + args.remote + ' → ' + local + '（仅新建）'
      if (outside) detail = '访问本地 dsh 工作区以外的目录。\n' + detail
    } else throw new Error('未知工具')
    const destination = desktop ? '交互桌面 ' + desktop.machine.user + ' · Session ' +
      desktop.machine.sessionId + ' · ' + desktop.machine.root : l.machine.root
    const reason = 'Windows ' + t.name + ' · ' + l.machine.hostname + ' · ' + destination + '\n' + detail
    const { recheck, confined, canAsk, revision, callerVersion } = await l.access.authorize(session, approval, { agent: exec.agent, toolName: 'vm_' + op,
      callId: exec.callId, signal, reason }, outside)
    async function checkWorkspace() {
      signal.throwIfAborted()
      if (l.desktop !== desktop || l.pairing) throw new Error('执行环境已变化，请重新确认。')
      if (exec.agent.session !== session || (await workspaceOf(session.id, session))?.id !== id)
        throw new Error('dsh 工作区已变化，请重新确认主机。')
      recheck()
    }
    await checkWorkspace()
    if (op === 'push') {
      data = await loadFile(localDir, args.local)
      await checkWorkspace()
    }
    if (op === 'process' && !meta.job) return {state:'listed',jobs:[...(l.jobs?.values() ?? [])].reverse()}
    async function request(message, payload) {
      try { await checkWorkspace() }
      catch (err) {
        if (message.op === 'exec' || message.op === 'workspaceExec') err.beforeLaunch = true
        throw err
      }
      const reply = desktop
        ? await desktop.request(message, payload, signal)
        : await send(t, message, payload, signal, l.runner, undefined, checkWorkspace)
      await checkWorkspace()
      return reply
    }
    if (action) return computerUse({desktop,revision,callerVersion,exec,signal,check:checkWorkspace,action,
      host:t.name + ' · ' + desktop.machine.user,
      send:a=>request({...meta,action:a})})
    if (file) {
      const result = await file.perform((operation,payload) => request({...operation,project},payload))
      return {...result,mode:desktop?'full':'lite'}
    }
    const previousJob = l.lastJob
    const jobs = l.jobs ??= new Map()
    if (op === 'exec') {
      if (confined) {
        // An older transport/runner must reject an unknown operation instead
        // of accidentally starting ordinary PowerShell.
        meta.op = 'workspaceExec'
        meta.arch = l.machine.arch
      }
      l.lastJob = meta.job
      if (jobs.size >= 50) jobs.delete(jobs.keys().next().value)
      jobs.set(meta.job,{job:meta.job,state:'submitted',startedAt:new Date().toISOString()})
    }
    let reply
    try {
      signal.throwIfAborted()
      reply = await request(meta, data)
      signal.throwIfAborted()
      l.verifiedAt = Date.now()
      l.lastError = undefined
      l.lastDiagnostic = undefined
    } catch (err) {
      if (l.desktop === desktop && !l.managed?.signal.aborted) {
        if (op === 'exec' && err.beforeLaunch && l.lastJob === meta.job) l.lastJob = previousJob
        l.lastError = toolMessage(op,err.message)
        l.lastDiagnostic = err.diagnostic
      }
      if (op === 'exec' && jobs.has(meta.job)) jobs.get(meta.job).state = err.beforeLaunch ? 'not_started' : 'unknown'
      const note = op === 'exec' && !err.beforeLaunch ? '，任务结果未知，请先用 vm_status 查询 ' + meta.job + '，勿自动重试' : ''
      throw new Error(err.message + note)
    }
    const { v, bytes, sha256: digest, ...res } = reply.meta
    if (jobs.has(meta.job)) Object.assign(jobs.get(meta.job),{state:res.state,exitCode:res.exitCode})
    if (res.stderr) res.stderr = compactStderr(res.stderr)
    res.mode = desktop ? 'full' : 'lite'
    if (desktop) {
      res.execution = 'desktop'
      res.sessionId = desktop.machine.sessionId
      if (res.state === 'blocked' && op === 'exec' && l.lastJob === meta.job) l.lastJob = previousJob
    }
    if (res.state === 'error') throw new Error(res.message)
    if (op === 'pull') {
      if (res.state !== 'downloaded' || res.file !== args.remote) throw new Error('文件响应不匹配')
      await checkWorkspace()
      await saveFile(localDir, args.local, reply.data)
      return { ...res, local: args.local, bytes, sha256: digest }
    }
    if (op === 'push' && (res.state !== 'uploaded' || res.fileSha256 !== sha256(data)))
      throw new Error('Windows 接收文件校验失败')
    if (op === 'exec' && confined && res.state !== 'blocked') {
      res.sandbox = { mode: 'workspace-write', enforcement: 'partial', root: desktop?.machine.root ?? l.machine.root }
      if (res.exitCode !== 0) res.sandbox.hint = canAsk
        ? '请检查 stderr。如确需区外写入，只将需审批的操作用 sandbox_permissions=require_escalated 和 justification 单独提交。请勿自动重放已执行的命令。'
        : '请检查 stderr。当前策略为 never，无法申请区外写入。请勿自动重放命令。'
    }
    return res
  }

  function invalidateAccess(session) {
    for (const link of links.values()) link.access.invalidate(session)
  }

  return { ui, tool, takeKit, invalidateAccess, dispose() {
    shutdown.abort()
    for (const id of links.keys()) detach(id)
    for (const id of pending.keys()) detach(id)
  } }
}
