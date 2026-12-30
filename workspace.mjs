import { mkdir, readFile, realpath, rename, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, sep, win32 } from 'node:path'
import { homedir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { programArgs } from './cua-program.mjs'
import { textOperation } from './text-tools.mjs'
import { identifier, loadFile, partsOf, saveFile, sha256 } from './wire.mjs'
import { targetFor, openTunnel, rustdeskPeer, loginUser } from './transport.mjs'
import { hostOS } from './control-platform.mjs'
import { createTransport, runnerDirectory } from './deploy.mjs'
import { loginIdentity, setupLogin } from './login.mjs'
import { startManaged } from './managed.mjs'
import { createHostKeys, hostAlias } from './hostkey.mjs'
import { errorWithDiagnostic } from './diagnostic.mjs'
import { connectionAccess } from './access.mjs'
import { computerAction, inputMethods, newerHelper } from './desktop-channel.mjs'
import { appPermissions } from './computer-use.mjs'
import { pairDesktop } from './desktop-host.mjs'
import { desktopKit, kitVersion } from './desktop-kit.mjs'
import { panelRequest } from './file-manager.mjs'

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
  hostKeys = createHostKeys(), trustTimeout = 120000, enroll = setupLogin, pair = pairDesktop, prepareKit, computerUse, programs, workspaceRegistry, sessions, policyOf, filePanelOptions, toolsChanged } = {}) {
  const file = join(home, 'targets.json')
  const links = new Map()
  const pending = new Map()
  const shutdown = new AbortController()
  let queue = Promise.resolve()

  // Take identity only from DSH. A conversation id is a lookup hint, never
  // a connection key. Detached side chats need not appear in the sidebar.
  function workspaceRef(sessionId, session) {
    if (!sessionId || !workspaceRegistry) return
    const workspaces = workspaceRegistry.list()
    const visited = new Set()
    while (sessionId && !visited.has(sessionId)) {
      visited.add(sessionId)
      const matches = workspaces.filter(w => w.sessionIds.includes(sessionId))
      if (matches.length > 1) throw new Error('无法唯一确定 dsh 工作区，请检查会话归属。')
      if (matches.length) return {workspace:matches[0]}
      const header = session?.header ?? sessions?.get(sessionId)?.header
      if (header?.cwd) {
        if (!isAbsolute(header.cwd)) return
        return {cwd:header.cwd}
      }
      // Only a DSH child without its own directory may inherit its parent.
      if (header?.origin !== 'subagent') return
      sessionId = header.parentSession
      session = undefined
    }
  }

  const resolvedPaths=new WeakMap()
  async function workspaceOf(sessionId,session) {
    const ref=workspaceRef(sessionId,session)
    if (!ref?.cwd) return ref?.workspace
    const owner=session ?? sessions?.get(sessionId)
    try {
      const workspace=await workspaceRegistry.resolveByPath(ref.cwd)
      if (owner && workspace) {
        const previous=resolvedPaths.get(owner)
        resolvedPaths.set(owner,{cwd:ref.cwd,id:workspace.id,path:workspace.path})
        if (previous?.id!==workspace.id && ref.cwd!==workspace.path) toolsChanged?.()
      } else if (owner) resolvedPaths.delete(owner)
      return workspace
    } catch (err) {
      if (owner) resolvedPaths.delete(owner)
      if (err.code!=='ENOENT' && err.code!=='ENOTDIR') throw err
    }
  }

  // Discovery is only a hint. Execution always resolves the live workspace
  // asynchronously and rechecks channel, token, grant and caller after approval.
  function toolProfile(session) {
    if (!session?.id || !links.size || shutdown.signal.aborted) return {}
    try {
      const ref=workspaceRef(session.id,session)
      let workspace=ref?.workspace
      if (ref?.cwd) {
        const cached=resolvedPaths.get(session)
        const matches=workspaceRegistry.list().filter(w=>w.path===ref.cwd ||
          (cached?.cwd===ref.cwd && cached.id===w.id && cached.path===w.path))
        if (matches.length===1) workspace=matches[0]
      }
      const link=links.get(workspace?.id)
      if (!link || link.abort.signal.aborted || link.pairing || link.replacing) return {}
      const desktop=link.desktop
      const live=desktop && !desktop.signal.aborted
      const access=link.access.describe(session)
      const ssh=!['blocked','high_grant_required'].includes(sshAccess(link,access))
      const allowed=access.effect!=='blocked'
      const command=allowed && (desktop ? !!live : ssh)
      const dual=allowed && !!link.dual && ssh
      let cua
      if (live && desktop.machine.computerUse && computerUse && session.header?.origin!=='subagent') {
        if (access.canGrant) cua='computer_use'
        else if (allowed && (access.effect!=='workspace' || access.policy==='ask'))
          cua=programs?.available?.(session)?'cua_run_code':'computer_use'
      }
      return {command,dual,cua}
    } catch { return {} }
  }

  function pruneRemovedWorkspaces() {
    for (const id of [...links.keys(), ...pending.keys()]) {
      if (!workspaceRegistry.get(id)) detach(id)
    }
  }

  // The initial connection and an explicit installer retry both use this
  // allowlist. Never expose the request, credentials, paths or SSH output.
  function progressReporter(state, active) {
    return (stage, { file, bytes, total, offset, attempt, full, alternate, block, blocks, files } = {}) => {
      if (!active()) return
      if (stage === 'retry' || stage === 'helperRetry') state.retry = true
      if (stage === 'helperBuild') state.retry = false
      state.updated = performance.now()
      state.progress = { stage, file, bytes, total, offset }
      if (stage === 'windowsDownload') Object.assign(state.progress, { attempt, full })
      if (stage === 'helperTransfer' || stage === 'helperChecksum')
        Object.assign(state.progress, { block, blocks })
      if (stage === 'helperDownload') state.progress.files = files
      if (alternate) state.progress.alternate = true
    }
  }

  function connectionProgress(id, sessionId) {
    const link = pending.get(id) ?? links.get(id)?.checking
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

  // Mirror dsh-cua-animations' turn ownership. Send random owner tokens, not
  // DSH session IDs. Old helpers never receive unsupported lifecycle packets.
  const turns=new WeakSet()
  const desktopBusy=new WeakSet()
  function release(link,session) {
    if (!session && link.desktop) programs?.invalidate(link.desktop)
    for (const [caller,cue] of link.cues ?? []) {
      if (session && caller!==session) continue
      clearInterval(cue.timer)
      link.cues.delete(caller)
      if (!cue.desktop.signal.aborted) cue.desktop.cue(link.project,cue.id,'clear')
    }
  }
  function endTurn(session) {
    turns.delete(session)
    for (const link of links.values()) release(link,session)
  }
  function cueOwner(link,session,desktop) {
    if (!desktop.cue) return
    link.cues ??= new Map()
    let cue=link.cues.get(session)
    if (!cue) {
      cue={desktop,id:randomUUID().replaceAll('-','')}
      link.cues.set(session,cue)
      // Without turn/start (older hosts), the helper retains the native
      // 60-second inactivity fallback rather than renewing indefinitely.
      if (turns.has(session)) {
        cue.timer=setInterval(()=>{
          if (desktop.signal.aborted || link.desktop!==desktop || !turns.has(session)) release(link,session)
          else desktop.cue(link.project,cue.id,'renew')
        },25000)
        cue.timer.unref()
      }
    }
    return cue.id
  }

  function detach(id) {
    const attempt = pending.get(id)
    if (attempt) discard(id, attempt)
    const link = links.get(id)
    if (link) release(link)
    link?.abort.abort()
    link?.managed?.close()
    links.delete(id)
  }

  function connectionError(link, err, message = err.message) {
    const tunnel = link.managed?.diagnostic?.()
    // An abort from rdcli already carries its transcript. Compare the whole
    // block before clipping it so a long transcript isn't appended twice.
    const detail = err.diagnostic || ''
    if (!tunnel) return errorWithDiagnostic(message, detail)
    if (detail.includes('[rdcli]\n' + tunnel)) return errorWithDiagnostic(message, detail)
    if (detail.includes(tunnel))
      return errorWithDiagnostic(message, detail.replace(tunnel, () => '[rdcli]\n' + tunnel))
    return errorWithDiagnostic(message, '[rdcli]\n' + tunnel.slice(-2100) + (detail ? '\n' + detail : ''))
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

  const modeOf = link => link.dual ? 'dual' : link.desktop ? 'full' : 'lite'
  const sshEnabled = link => !link.abort.signal.aborted && !link.replacing && (!link.desktop || link.dual)
  const highSSH = link => link.machine.elevated === true || ['high','system'].includes(link.machine.integrity)
  function sshAccess(link,access) {
    if (!sshEnabled(link) || !tokenKnown(link) || access.effect==='blocked') return 'blocked'
    if (highSSH(link) && !(access.highGranted && access.effect==='authorized'))
      return access.policy==='ask' ? 'prompt' : 'high_grant_required'
    return access.effect
  }
  const tokenKnown = link => typeof link.machine.elevated === 'boolean' &&
    ['low','medium','high','system'].includes(link.machine.integrity)

  // All tool traffic for SSH, including the fixed ZIP transfer, uses the
  // verified connection. A token mismatch invalidates both grants and routes.
  async function sendSSH(id, link, meta, data, signal, check) {
    if (!tokenKnown(link)) throw new Error('无法核对 SSH 令牌，请重新连接。')
    try { return await send(link.target,meta,data,signal,link.runner,undefined,check) }
    catch (err) {
      if (err.tokenChanged && links.get(id) === link) detach(id)
      throw err
    }
  }

  function status(id, session, sidebar = false) {
    const l = links.get(id)
    if (!l) return null
    const { name, port, exchangeDir } = l.target
    const desktop = l.desktop
    const offline = l.abort.signal.aborted || !!desktop?.signal.aborted
    const mode = modeOf(l)
    const ssh = sshEnabled(l) && tokenKnown(l)
    const high = highSSH(l)
    const workspaceSandbox = !offline && (!desktop || desktop.machine.workspaceExec === true)
    const access = l.access.describe(session, sidebar)
    access.canGrantHigh = access.canGrantHigh && ssh && high
    if (offline && !ssh) {
      access.effect = 'blocked'
      access.message = '交互桌面已断开，请重新配对或明确切回 SSH 通道。'
      access.canGrant = false
      if (!desktop) access.message = '连接已关闭，请重新连接。'
    } else if (offline) {
      access.message = '交互桌面已断开，仅显式 SSH 操作可用。' + access.message
    } else if (desktop && access.effect === 'workspace' && !workspaceSandbox) {
      access.message = (desktop.machine.sandboxIssue || '当前助手没有可用的写入沙箱。') +
        '工作区文件工具可用，受限命令将停止。'
    }
    const observed = desktop?.machine.helperVersion ?? l.helperSetup?.lastPaired
    const kitRelation = observed === kitVersion ? 'current' : newerHelper(kitVersion,observed) ? 'older' :
      newerHelper(observed,kitVersion) ? 'newer' : 'unknown'
    return { name, port, exchangeDir, project: l.project, hostname: l.machine.hostname, runner: l.runner,
      mode, user:desktop?.machine.user ?? l.target.user, kitVersion,
      sshUser:l.target.user, sshRoot:l.machine.root,
      channels: {
        ssh:{user:l.target.user,root:l.machine.root,sessionId:l.machine.sessionId,interactive:false,
          connected:!l.abort.signal.aborted,enabled:ssh,integrity:l.machine.integrity || 'unknown',
          elevated:l.machine.elevated ?? null,highPrivilege:high,
          access:sshAccess(l,access)},
        ...(desktop && {desktop:{user:desktop.machine.user,root:desktop.machine.root,sessionId:desktop.machine.sessionId,
          connected:!offline,enabled:!offline,interactive:true,integrity:desktop.machine.integrity || 'unknown',
          elevated:false,access:offline ? 'blocked' : access.effect}})
      },
      capabilities: { commands:!offline || ssh, files:!offline || ssh, jobs:!offline || ssh, workspaceSandbox,
        interactive:!!desktop && !offline, computerUse:!!computerUse && desktop?.machine.computerUse===true && !offline,
        commandsWhenLocked:!offline && (!desktop || desktop.machine.commandsWhenLocked === true),
        commandsWithoutLogin:ssh },
      access, execution: desktop ? 'desktop' : 'ssh',
      ...(desktop ? { desktop: { ...desktop.machine, connected: !offline,
        sharedWorkspace: !!l.machine.root && win32.relative(l.machine.root, desktop.machine.root) === '' } } : {}),
      windows: l.machine.release, arch: l.machine.arch, root: desktop?.machine.root ?? l.machine.root,
      automatic: !!l.managed, verifiedAt: l.verifiedAt, lastError: l.lastError,
      ...(sidebar && {kitRelation}),
      ...(sidebar && !offline && desktop?.permissions && {appPermissions:desktop.permissions.list()}),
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

  async function ensureKit(link, signal, report = link.report) {
    if (!prepareKit || link.target.desktopSetup === false) return
    const timeout = AbortSignal.timeout(135000)
    const combined = AbortSignal.any([signal,link.abort.signal,timeout])
    const lastPaired = (await readFile(pairingRecord(link),'utf8').catch(()=> '')).trim()
    const history = /^\d{1,6}\.\d{1,6}\.\d{1,6}(?:-beta\.\d{1,6})?$/.test(lastPaired) ? {lastPaired} : {}
    try {
      const setup = await prepareKit(link.target,link.runner,combined,report)
      combined.throwIfAborted()
      return {...setup,...history}
    } catch (err) {
      signal.throwIfAborted()
      link.abort.signal.throwIfAborted()
      // Only structured helper diagnostics belong in the sidebar. Neither
      // raw stderr nor historical versions indicate an active desktop.
      const message = timeout.aborted ? '桌面助手准备超时，请重新检查助手。' : '桌面助手准备失败，请重新检查助手。'
      return {...(err.kitFailure || {state:'error',message:message + ' SSH 通道仍可用。',
        diagnostic:'[阶段] 准备桌面助手\n[原因] ' + message}),...history}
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
      // rdcli's "permission denied" refers to tunnel access, not SSH login.
      if (managed?.signal?.aborted && managed.signal.reason === err) throw fail()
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
    if (toolsChanged) abort.signal.addEventListener('abort',toolsChanged,{once:true})
    toolsChanged?.()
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
    link.report = progressReporter(link, () => pending.get(id) === link && !abort.signal.aborted)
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
      if ((mode === 'full' || mode === 'dual' || mode === 'replace') && !access.canWorkspace)
        throw new Error('请从使用「完全权限」或「工作区内修改」的主对话配对交互桌面。')
    }
    check()
    if (link.pairing) throw new Error('正在配对交互桌面，请稍候。')
    if (mode === 'replace') {
      if (!link.desktop || link.desktop.signal.aborted) throw new Error('桌面配对已变化，请刷新状态。')
      // Keep the disconnected desktop as a blocking target while the user
      // changes Windows sessions. Only an explicit lite selection enables SSH.
      link.replacing = true
      link.desktop.close()
      return
    }
    let desktop
    const needsDesktop = mode === 'full' || mode === 'dual'
    if (mode === 'dual' && !tokenKnown(link)) throw new Error('无法核验 SSH 令牌，请先重新连接。')
    if (needsDesktop && link.desktop && !link.desktop.signal.aborted) {
      if (body.reuse !== true || code !== undefined || modeOf(link) === mode)
        throw new Error('请先断开已配对的交互桌面。')
      // The paired desktop remains the default. Changing whether the second
      // route is available still invalidates all previous consent.
      release(link)
      link.dual = mode === 'dual'
      link.filePanel?.close()
      link.access.retarget()
      toolsChanged?.()
      return
    }
    if (needsDesktop) {
      const combined = AbortSignal.any([signal, link.abort.signal, AbortSignal.timeout(45000)])
      link.pairing = true
      toolsChanged?.()
      try {
        desktop = await pair(link.target, link.project, code, combined)
        if (desktop.machine.computerUse) await programs?.prepare?.()
        if ((await workspaceOf(sessionId))?.id !== id) throw new Error('dsh 工作区已变化。')
        combined.throwIfAborted()
        check()
        if (desktop.machine.elevated === true || ['high','system'].includes(desktop.machine.integrity))
          throw new Error('请用普通权限打开交互桌面助手。')
        if (desktop.signal.aborted || desktop.machine.hostname !== link.machine.hostname)
          throw new Error('交互桌面已断开或主机名与 SSH 主机不一致。')
        if (desktop.identity) {
          desktop.permissions=await appPermissions(home,[id,pairingRecord(link),desktop.identity,desktop.machine.user])
          combined.throwIfAborted()
          check()
        }
      } catch (err) {
        desktop?.close()
        throw err
      } finally { link.pairing = false; toolsChanged?.() }
    } else if (mode !== 'lite' || !link.desktop) throw new Error('无效的执行环境选择。')
    const old = link.desktop
    release(link)
    link.desktop = desktop
    link.dual = mode === 'dual'
    link.replacing = false
    old?.close()
    function resetTarget() {
      if (link.desktop !== desktop) return
      release(link)
      link.filePanel?.close()
      link.access.retarget()
      link.jobs = new Map()
      link.lastJob = link.lastError = link.lastDiagnostic = undefined
      toolsChanged?.()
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
      if (transfer && !desktop && highSSH(link) && !(access.highGranted && access.effect === 'authorized'))
        throw new Error('高权限 SSH 通道未授权，请下载助手包或单独授权。')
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
        : await sendSSH(id,link,meta,bytes,combined,guard)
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
    if (action==='fileAuthorize'||action==='fileOpen'||action==='fileRequest') {
      const link=links.get(id), session=sessions?.get(sessionId)
      // File manager is an operator control, independent of model grants.
      const revision=body.revision
      const guard=()=>{
        if (!id||body.expectedWorkspaceId!==id||!session||session.id!==sessionId||
            session.header?.origin==='subagent'||sessions.get(sessionId)!==session||
            !link||link!==links.get(id)||link.abort.signal.aborted||
            link.access.describe(session,true).revision!==revision)
          throw new Error('文件管理会话已变化，请重新打开连接面板。')
      }
      guard()
      // Mint a short-lived opening grant only for this live link. Keep
      // the panel's existing independent ticket for all later requests.
      if (action==='fileAuthorize') {
        signal.throwIfAborted()
        const now=performance.now()
        const grants=link.fileOpenings??=new Map()
        for (const [key,entry] of grants) if (entry.expires<=now) grants.delete(key)
        if (grants.size>=16) grants.delete(grants.keys().next().value)
        const grant=randomUUID()
        grants.set(grant,{session,revision,expires:now+30000})
        return {grant}
      }
      if (action==='fileOpen') {
        const entry=link.fileOpenings?.get(body.grant)
        if (!entry || entry.session!==session || entry.revision!==revision || performance.now()>=entry.expires)
          throw new Error('文件面板的打开凭证已失效或不匹配，请返回连接面板重新打开。若反复出现，请刷新 DSH 客户端。')
        link.fileOpenings.delete(body.grant)
        signal.throwIfAborted()
        await checkTarget(link.target)
      }
      return panelRequest({...filePanelOptions,home,link,workspace,session,body,signal,guard})
    }
    const result = {}
    if (action === 'save' || action === 'remove') {
      const key = identifier(body.host?.name)
      await serialize(() => change(key, action === 'save' ? body.host : null, body.createOnly, id))
    } else if (action === 'trust' || action === 'login' || action === 'adminLogin' || action === 'repairKeys' || action === 'cancelTrust') {
      Object.assign(result, await decide(id, body, signal))
    } else if (action === 'forgetApp') {
      const link=links.get(id)
      const desktop=link?.desktop
      const caller=sessions?.get(sessionId)
      const check=()=>{
        signal.throwIfAborted()
        const current=link?.access.describe(caller,true)
        if (!id || id!==body.expectedWorkspaceId || !caller || caller!==sessions.get(sessionId) ||
          link!==links.get(id) || !current?.canWorkspace || current.revision!==body.revision || body.scope!=='workspace' ||
          !desktop?.permissions || desktop.signal.aborted || link.desktop!==desktop ||
          !desktop.permissions.list().some(item=>item.id===body.app))
          throw new Error('应用权限已变化，请刷新后重试。')
      }
      check()
      await desktop.permissions.forget(body.app,check)
      release(link)
    } else if (action === 'checkKit') {
      const link = links.get(id)
      const caller = sessions?.get(sessionId)
      const revision = link?.access.describe(caller,true)
      if (!id || id !== body.expectedWorkspaceId || !link || link.abort.signal.aborted || !caller ||
          !revision.canWorkspace || revision.revision !== body.revision || body.scope !== 'workspace' ||
          link.checking || link.target.desktopSetup === false || !prepareKit)
        throw new Error('请在已连接的主对话刷新后重试。')
      const check = {started:performance.now()}
      link.checking = check
      const report = progressReporter(check, () => links.get(id) === link && link.checking === check && !link.abort.signal.aborted)
      try {
        const setup = await ensureKit(link,signal,report)
        if (links.get(id) !== link) throw new Error('连接已变化。')
        link.helperSetup = setup
      } finally { delete link.checking }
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
        if (link.desktop?.signal.aborted && !sshEnabled(link)) throw new Error('交互桌面已断开，请重新配对或切回 SSH 通道。')
        if (['reviewHigh','grantHigh'].includes(body.setting) &&
            (!sshEnabled(link) || !highSSH(link) || !tokenKnown(link) || link.pairing))
          throw new Error('当前没有可授权的高权限 SSH 通道。')
        if (['workspace', 'grant'].includes(body.setting) && link.target.runnerDir) {
          for (const root of [link.machine.root, link.desktop?.machine.root]) {
            if (!root) continue
            const rel = win32.relative(root, link.target.runnerDir)
            if (!win32.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..\\'))
              throw new Error('请先将 Windows 运行器目录移到 Windows 工作区之外，再设置工作区授权。')
          }
        }
        const review = link.access.change(sessionId, body)
        if (link.filePanel && link.access.describe(sessions.get(sessionId),true).revision!==body.revision)
          link.filePanel.close()
        if (review) result.highReview = review
        else { release(link); toolsChanged?.() }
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
      hostOS, defaults: { user: 'dshtest', identityFile: join(homedir(), '.ssh', 'dsh_vm'),
      exchangeDir: join(homedir(), 'vm-exchange') }, hosts: Object.keys(table).map(k => {
      const t = profile(targetFor(table, k))
      return { ...t, peer: rustdeskPeer(t) }
    }), active: status(id, sessions?.get(sessionId), true) }
  }

  async function tool(op, args, exec, approval) {
    const toolName='vm_'+op
    if (op==='transfer') {
      if (!['push','pull'].includes(args.direction)) throw new Error('direction 必须是 push 或 pull。')
      if (args.direction==='pull' && args.replace) throw new Error('下载只允许新建文件，请勿传 replace:true。')
      op=args.direction
    } else if (op==='status' && args.jobs===true) {
      if (args.job!==undefined) throw new Error('jobs 和 job 不能同时使用。')
      op='process'
    }
    try { return await executeTool(op,args,exec,approval,toolName) }
    catch (err) {
      if (typeof err?.message === 'string') {
        const message = toolMessage(op,err.message)
        if (message !== err.message) throw new Error(message)
      }
      throw err
    }
  }

  async function executeTool(op, args, exec, approval,toolName) {
    pruneRemovedWorkspaces()
    const session = exec.agent?.session
    const workspace = await workspaceOf(session?.id, session)
    const id = workspace?.id
    const l = links.get(id)
    if (!l) throw new Error('当前 dsh 工作区没有绑定远程主机。请从左侧栏的「RustDesk 连接」选择主机，禁止改为在本机执行。')
    if (op === 'status' && args.job === undefined) return status(id, session)
    if (l.abort.signal.aborted) throw new Error('自动隧道已关闭，请断开后重新连接。')
    const { target:t, project, desktop:paired } = l
    if (l.pairing) throw new Error('交互桌面正在配对，请等待切换完成。')
    const mode = modeOf(l)
    const fileTool = ['push','pull','read','write','search','apply_patch'].includes(op)
    const jobQuery = (op === 'process' || op === 'status') && args.job !== undefined
    const blocked = (reason,message) => ({state:'blocked',reason,executed:false,message})
    if (args.channel !== undefined && (!fileTool || !['ssh','desktop'].includes(args.channel)))
      throw new Error('只有文件工具可以指定 channel，取值为 ssh 或 desktop。')
    if (op === 'ssh_exec') {
      if (!l.dual) return blocked('dual_required','vm_ssh_exec 仅在双通道可用，请先核对 vm_status。')
      if (args.interactive) return blocked('ssh_noninteractive','SSH 不提供交互桌面，未执行。')
    }
    // Dual job IDs keep their origin even after reconnect or eviction from
    // the recent-jobs list. Never probe both accounts for the same job.
    let route = paired ? 'desktop' : 'ssh'
    if (fileTool && args.channel) route = args.channel
    if (op === 'ssh_exec') { route = 'ssh'; op = 'exec' }
    if (jobQuery && typeof args.job === 'string') {
      const recorded = l.jobs?.get(args.job)?.channel
      if (recorded) route = recorded
      else if (/^(ssh|desktop)-[0-9a-f-]{36}$/.test(args.job)) route = args.job.split('-')[0]
      else if (l.dual) return blocked('unknown_job_channel','无法确定任务所属通道，请使用本次双通道命令返回的任务 ID。')
    }
    const desktop = route === 'desktop' ? paired : undefined
    const listing = op === 'process' && !jobQuery
    if (route === 'desktop' && !desktop) return blocked('desktop_required','该操作需要配对桌面。')
    if (route === 'ssh' && !sshEnabled(l)) return blocked('ssh_disabled','当前未启用 SSH 操作，请在面板中核对运行模式。')
    if (desktop?.signal.aborted && !(listing && sshEnabled(l)))
      return blocked('desktop_disconnected','交互桌面已断开，请重新配对。未回退到 SSH。')
    const machine = desktop?.machine ?? l.machine
    const high = !desktop && highSSH(l) && !listing
    const context = {mode,channel:route,execution:route,user:desktop ? machine.user : t.user,
      sessionId:machine.sessionId,integrity:machine.integrity || 'unknown',elevated:desktop ? false : machine.elevated}
    const program = op==='cua_run_code'
    const isComputer = op==='computer_use' || program
    const signal = AbortSignal.any([exec.signal, l.abort.signal, shutdown.signal,
      ...(isComputer && desktop ? [desktop.signal] : [])])
    const meta = { op:op === 'process' ? 'status' : op, project }
    let detail, data, localDir, file, action, outside = false
    if (isComputer) {
      if (!desktop) return {state:'blocked',reason:'full_mode_required',executed:false,message:'Computer Use 需要配对交互桌面通道或双通道。'}
      if (!computerUse || desktop.machine.computerUse!==true)
        return {state:'blocked',reason:'helper_update_required',executed:false,message:'请更新桌面助手并重新配对。'}
      outside = true
      if (program) {
        if (!programs) return blocked('ptc_unavailable','未加载 dsh Node PTC，请使用 vm_computer_use。')
        args = programArgs(args)
        detail = '在 dsh 本机 Node PTC 中执行代码，使用当前本地沙箱及对话变量，可操作工作区外的远程桌面。\n'+args.code
      } else {
        if (args.method==='scroll' && (['appId','windowId','snapshotId','x','y'].some(k=>args[k]==null) ||
            ['lines','deltaLinesX','deltaLinesY'].every(k=>args[k]===undefined)))
          throw new Error('scroll 需要 appId、windowId、snapshotId、x、y、滚动量（lines 或 deltaLinesX/Y）和 useSystemInput: true。请先观察滚动区域。')
        action = computerAction(args)
        detail = 'Computer Use 在工作区范围外访问 Windows 桌面 · ' + action.method +
          (action.windowId ? ' · 窗口 ' + action.windowId : '') +
          (inputMethods.includes(action.method) ? (action.useSystemInput ? ' · 系统键鼠' : ' · 请求后台窗口消息') : '')
      }
    } else if (op === 'exec') {
      if (args.interactive !== undefined && typeof args.interactive !== 'boolean') throw new Error('interactive 必须是布尔值。')
      if (args.interactive && !desktop) return {state:'blocked',reason:'full_mode_required',executed:false,
        message:'此测试需要交互桌面通道或双通道。请在运行模式中配对，未执行命令。'}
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
      Object.assign(meta, { command: args.command, seconds, job: (l.dual ? route + '-' : '') + randomUUID() })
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
      catch { throw new Error('任务 ID 无效，请使用 vm_exec 或 vm_ssh_exec 返回的任务 ID。') }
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
    const reason = 'Windows ' + t.name + ' · ' + l.machine.hostname + ' · ' +
      (desktop ? '' : 'SSH · ' + t.user + ' · ') + destination + '\n' +
      (high ? '警告：本次操作使用高权限 SSH 令牌（' + context.integrity + '），请核对命令、文件和影响范围。\n' : '') + detail
    const { recheck, confined, canAsk, revision, callerVersion } = await l.access.authorize(session, approval, { agent: exec.agent, toolName,
      callId: exec.callId, signal, reason }, outside, high)
    const appRevision=isComputer && desktop.permissions?.version
    async function checkWorkspace() {
      signal.throwIfAborted()
      if (isComputer && desktop.permissions?.version!==appRevision) throw new Error('应用权限已变化，请重新选择应用。')
      if (l.desktop !== paired || modeOf(l) !== mode || l.pairing || l.replacing) throw new Error('执行环境已变化，请重新确认。')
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
    async function request(message, payload, current=signal) {
      try { await checkWorkspace() }
      catch (err) {
        if (message.op === 'exec' || message.op === 'workspaceExec') err.beforeLaunch = true
        throw err
      }
      const reply = desktop
        ? await desktop.request(message, payload, current)
        : await sendSSH(id, l, message, payload, signal, checkWorkspace)
      await checkWorkspace()
      return reply
    }
    if (isComputer) {
      if (desktopBusy.has(desktop)) throw new Error('桌面有正在进行的操作或授权，请等待完成。')
      desktopBusy.add(desktop)
      const dispatch = (step,current) => computerUse({desktop,revision,callerVersion,exec,program,signal:current,
        check:async()=>{await checkWorkspace();current.throwIfAborted()},action:step,
        host:t.name + ' · ' + desktop.machine.user,permissions:desktop.permissions,
        send:a=>request({op:'computer_use',project,action:a,
          ...(a.windowId && desktop.cue && {cueOwner:cueOwner(l,session,desktop)})},undefined,current)})
      try {
        if (!program) return await dispatch(action,signal)
        const result = await programs.run({session,desktop,revision,callerVersion,signal,check:checkWorkspace,dispatch,args})
        if (result.state!=='ok') release(l,session)
        return result
      } catch (error) {
        if (program) release(l,session)
        throw error
      } finally { desktopBusy.delete(desktop) }
    }
    if (file) {
      const result = await file.perform((operation,payload) => request({...operation,project},payload))
      return {...result,...context}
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
      jobs.set(meta.job,{job:meta.job,...context,state:'submitted',startedAt:new Date().toISOString()})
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
      if (l.desktop === paired && !l.managed?.signal.aborted && !err.tokenChanged) {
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
    Object.assign(res,context)
    if (res.state === 'blocked' && op === 'exec' && l.lastJob === meta.job) l.lastJob = previousJob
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
    toolsChanged?.()
    programs?.invalidate(undefined,session)
    for (const link of links.values()) {
      if(link.filePanel?.session===session)link.filePanel.close()
      release(link,session)
      link.access.invalidate(session)
    }
  }

  return { ui, tool, toolProfile, takeKit, invalidateAccess, beginTurn:session=>turns.add(session), endTurn, dispose() {
    shutdown.abort()
    programs?.invalidate()
    for (const id of links.keys()) detach(id)
    for (const id of pending.keys()) detach(id)
  } }
}
