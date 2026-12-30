import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { isAbsolute } from 'node:path'
import { isIP } from 'node:net'
import { Readable } from 'node:stream'
import { encode, identifier, MAX_FILE, receive } from './wire.mjs'
import { hostAlias, unknownKeyType } from './hostkey.mjs'
import { openSSH, rustdeskApp } from './control-platform.mjs'
import { decodeStderr, errorWithDiagnostic } from './diagnostic.mjs'

export function rustdeskPeer(t, forUri = false) {
  const id = t.rustdeskId
  if (typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{2,31}$/.test(id))
    throw new Error('请填写有效的 RustDesk ID，服务器地址在下方单独填写')
  if (t.serverMode == null || t.serverMode === 'default') return id
  if (t.serverMode === 'public') return id + '@public'
  if (t.serverMode !== 'custom') throw new Error('请选择 RustDesk 服务器')
  const server = t.server
  const match = typeof server === 'string' && /^([a-zA-Z0-9.-]{1,253})(?::([0-9]{1,5}))?$/.exec(server)
  if (!match || match[1].toLowerCase() === 'public' ||
      (match[2] && (+match[2] < 1 || +match[2] > 65535)) ||
      (/^[0-9.]+$/.test(match[1]) && isIP(match[1]) !== 4) ||
      match[1].split('.').some(s => !/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(s)))
    throw new Error('ID 服务器应为域名或 IPv4，可带端口，例如 rd.example.com:21116')
  if (typeof t.publicKey !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(t.publicKey))
    throw new Error('请填写 ID 服务器的 Base64 公钥（id_ed25519.pub），不能使用私钥或密码')
  const key = forUri ? t.publicKey.replaceAll('+', '%2B') : t.publicKey
  return id + '@' + server + '?key=' + key
}

export function loginUser(user) {
  if (typeof user !== 'string' || !/^[\p{L}\p{N}_][\p{L}\p{N}_. -]{0,62}$/u.test(user) || /[. ]$/.test(user))
    throw new Error('请填写 Windows 本地账户名。')
  return user
}

export function targetFor(table, key) {
  const name = identifier(key)
  if (!Object.hasOwn(table, name)) throw new Error('Unknown VM target')
  const t = table[name]
  loginUser(t.user)
  if (!Number.isInteger(t.port) || t.port < 1024 || t.port > 65535 ||
      typeof t.identityFile !== 'string' || !isAbsolute(t.identityFile) ||
      typeof t.exchangeDir !== 'string' || !isAbsolute(t.exchangeDir))
    throw new Error('请检查本地端口、Windows 用户及 DSH 主控端的两个绝对路径')
  rustdeskPeer(t)
  return { ...t, name }
}

export function sshBaseArgs(t) {
  return [
    '-F', 'none', '-T', '-p', String(t.port), '-l', loginUser(t.user),
    '-o', 'HostKeyAlias=' + hostAlias(t), '-o', 'StrictHostKeyChecking=yes',
    '-o', 'IdentitiesOnly=yes', '-o', 'ForwardAgent=no',
    '-o', 'ClearAllForwardings=yes', '-o', 'ConnectTimeout=40',
    '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3'
  ]
}

export function sshArgs(t, command = 'C:\\DshVM\\node.exe C:\\DshVM\\runner.mjs') {
  return [
    ...sshBaseArgs(t), '-v', '-i', t.identityFile, '-o', 'BatchMode=yes', '-o', 'PreferredAuthentications=publickey',
    '127.0.0.1', command
  ]
}

export function loginMethods(detail) {
  if (/Host key verification failed|IDENTIFICATION HAS CHANGED|REVOKED/i.test(detail)) return
  const match = /Permission denied \(([a-z0-9,@._-]+)\)\.?\s*$/i.exec(detail)
  return match?.[1].toLowerCase().split(',')
}

// The client's verbose trace distinguishes "Exit status -1" (no status)
// from an explicit remote 255. Never expose the trace, command or stdout.
function sshSummary(stderr) {
  const text = decodeStderr(stderr.subarray(-65536))
  const authenticated = /^Authenticated to 127\.0\.0\.1\b|^debug1: Authentication succeeded \(/m.test(text)
  const sent = /^debug1: Sending command:/m.test(text)
  const status = /^debug1: Exit status (-?\d+)\s*$/m.exec(text)?.[1]
  const detail = text.split(/\r?\n/).map(line => line.replace(/debug[123]:.*$/i, '')).filter(line =>
    line && !/^(?:Authenticated to |Transferred: sent |Bytes per second:|OpenSSH[_ ]|SSH client |Running on |Started with:)/i.test(line)
  ).join('\n').replace(/(?:^|\n)[^\n]*@127\.0\.0\.1: Permission denied/g, '\nPermission denied')
    .trim().slice(-3600)
  return { detail, authenticated, sent, status }
}

export function sshFailure(t, err, stderr, stdout = Buffer.alloc(0), elapsed) {
  const { detail, authenticated, sent, status } = sshSummary(stderr)
  const code = err.code ?? err.signal ?? 'unknown'
  const remote = Number.isInteger(err.code) && (err.code !== 255 || status === '255')
  const notes = []
  if (authenticated) notes.push('已通过 SSH 身份验证')
  if (sent) notes.push('已发送远端命令')
  if (status === '-1') notes.push('未收到远端退出状态')
  else if (status) notes.push('远端退出码 ' + status)
  if (elapsed != null) notes.push('耗时 ' + (elapsed / 1000).toFixed(1) + ' 秒')
  if (stdout.length) notes.push('收到 ' + stdout.length + ' 字节响应')
  let message = 'SSH 连接或执行失败，远端结果未知。'
  if (remote) {
    if (/系统找不到指定的(路径|文件)|cannot find the (path|file) specified|not recognized|无法将.*识别为/i.test(detail))
      message = 'Windows 找不到运行器路径，请检查主机的运行器目录和 node.exe。'
    else if (/MODULE_NOT_FOUND|cannot find (module|package)/i.test(detail))
      message = 'Windows 运行器缺少脚本，请检查运行器目录下的 runner.mjs 和 wire.mjs。'
    else if (/拒绝访问|access is denied|permission denied|EACCES/i.test(detail))
      message = 'Windows 拒绝执行运行器，请检查当前账户对运行器目录的读取和执行权限。'
    else message = 'Windows 运行器执行失败，远端退出码 ' + code + '。'
  } else if (err.code === 'ENOENT') message = '缺少 OpenSSH 组件 ssh。'
  else if (err.code === 255 && authenticated) message = 'SSH 已登录，但未能确认远端命令结果。'
  else if (err.code === 255) message = 'SSH 连接失败，请查看本次 SSH 错误日志。'
  else if (err.killed && err.signal === 'SIGTERM') message = '等待 SSH 响应超时，远端结果未知。'
  const failure = errorWithDiagnostic(message, ['[SSH] exit code=' + code, notes.join('，'), detail].filter(Boolean).join('\n'))
  if (err.code === 255 && !remote && !authenticated && !sent) {
    failure.unknownKey = unknownKeyType(detail, t)
    failure.loginMethods = loginMethods(detail)
    if (failure.loginMethods)
      failure.message = 'SSH 身份验证失败。请断开后重新连接，核对 Windows 账户并检查公钥文件权限。'
  }
  if (err.code === 255 && !remote) failure.sshInterrupted = true
  if (authenticated || sent) failure.sshSession = true
  if (stdout.length && stdout.length <= 65536) {
    const markers = stdout.toString('utf8').matchAll(/^DSH_BYTES ([0-9]{1,9})\r?$/gm)
    const last = Array.from(markers).at(-1)
    if (last) failure.received = Number(last[1])
  }
  if (remote) {
    failure.remoteCommand = true
    failure.remoteExit = err.code
  }
  return failure
}

export async function runSSH(t, command, input, signal, timeout, maxBuffer = 65536, onOutput) {
  signal.throwIfAborted()
  const started = performance.now()
  return new Promise((resolve, reject) => {
    const child = execFile(openSSH('ssh'), sshArgs(t, command), {
      signal, timeout, maxBuffer,
      windowsHide: true, encoding: 'buffer', env: { ...process.env, LC_ALL: 'C' }
    }, (err, stdout, stderr) => {
      if (err) return reject(sshFailure(t, err, stderr, stdout, performance.now() - started))
      resolve({ stdout, stderr })
    })
    // A closed input pipe can race the client's own exit and diagnostics.
    if (onOutput) child.stdout?.on('data', onOutput)
    child.stdin.on('error', () => {})
    if (typeof input === 'function') input(child.stdin)
    else child.stdin.end(input)
  })
}

export async function request(t, meta, data, signal, command, run = runSSH) {
  const { stdout, stderr } = await run(t, command, encode(meta, data), signal,
    ((meta.seconds ?? 90) + 35) * 1000, MAX_FILE + 512 * 1024)
  // The launcher reports a short ASCII token stamp before the binary open
  // frame. A mismatch on later requests stops before Node reads any input.
  const prefix = stdout.subarray(0,256).toString('ascii')
  if (/^DSH_TOKEN_CHANGED\r?\n/.test(prefix)) {
    throw Object.assign(new Error('SSH 登录令牌变化或无法核验。未运行本次操作，已断开连接，请重新连接并授权。'),
      {tokenChanged:true,beforeLaunch:true})
  }
  const stamp = meta.op === 'open' && /^DSH_TOKEN (S-1-[0-9-]{1,160} (\d{1,10}) (\d{1,5}) ([01]))\r?\n/.exec(prefix)
  try {
    const packet = await receive(Readable.from([stamp ? stdout.subarray(stamp[0].length) : stdout]))
    if (stamp) {
      const rid = Number(stamp[3])
      packet.tokenStamp = stamp[1]
      Object.assign(packet.meta,{sessionId:Number(stamp[2]),elevated:stamp[4] === '1',
        integrity:rid >= 16384 ? 'system' : rid >= 12288 ? 'high' : rid >= 8192 ? 'medium' : 'low'})
    }
    return packet
  }
  catch {
    throw errorWithDiagnostic('Windows 运行器未返回有效响应，请检查运行器目录中的脚本和 SSH 默认 shell。',
      '[SSH] exit code=0\n' + sshSummary(stderr).detail +
      '\n[runner] invalid response (' + stdout.length + ' bytes)')
  }
}

export async function openTunnel(t, signal) {
  if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY)
    throw new Error('此 Linux Host 没有图形会话。请在同一网络命名空间预先建立 RustDesk TCP 映射。')
  signal.throwIfAborted()
  const app = spawn(rustdeskApp(), ['--port-forward', rustdeskPeer(t, true)],
    { detached: true, stdio: 'ignore' })
  await once(app, 'spawn')
  app.unref()
  return { state: 'ui_requested', mapping: '127.0.0.1:' + t.port + ' → 127.0.0.1:22',
    note: '请在 RustDesk 中确认目标并建立映射，然后点击「连接已有隧道」。' }
}
