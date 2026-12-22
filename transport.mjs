import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { isAbsolute } from 'node:path'
import { isIP } from 'node:net'
import { Readable } from 'node:stream'
import { encode, identifier, MAX_FILE, receive } from './wire.mjs'
import { hostAlias, unknownKeyType } from './hostkey.mjs'
import { errorWithDiagnostic } from './diagnostic.mjs'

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
    throw new Error('请检查本地端口、Windows 用户及两个 Linux 绝对路径')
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

export function sshArgs(t) {
  return [
    ...sshBaseArgs(t), '-i', t.identityFile, '-o', 'BatchMode=yes', '-o', 'PreferredAuthentications=publickey',
    '127.0.0.1', 'C:/DshVM/node.exe C:/DshVM/runner.mjs'
  ]
}

export function loginMethods(detail) {
  if (/Host key verification failed|IDENTIFICATION HAS CHANGED|REVOKED/i.test(detail)) return
  const match = /Permission denied \(([a-z0-9,@._-]+)\)\.?\s*$/i.exec(detail)
  return match?.[1].toLowerCase().split(',')
}

export async function request(t, meta, data, signal) {
  const input = encode(meta, data)
  signal.throwIfAborted()
  const output = await new Promise((resolve, reject) => {
    const child = execFile('ssh', sshArgs(t), {
      signal, timeout: ((meta.seconds ?? 90) + 35) * 1000,
      windowsHide: true, encoding: 'buffer', maxBuffer: MAX_FILE + 512 * 1024, env: { ...process.env, LC_ALL: 'C' }
    }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout)
      const detail = stderr.toString('utf8').trim().slice(-2400)
      const failure = errorWithDiagnostic('SSH 连接或执行失败，远端结果未知。' + (detail || err.code || err.message), detail)
      if (err.code === 255) {
        failure.unknownKey = unknownKeyType(detail, t)
        failure.loginMethods = loginMethods(detail)
      }
      reject(failure)
    })
    child.stdin.on('error', err => { if (err.code !== 'EPIPE') reject(err) })
    child.stdin.end(input)
  })
  return receive(Readable.from([output]))
}

export async function openTunnel(t, signal) {
  if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY)
    throw new Error('此 Linux Host 没有图形会话。请在同一网络命名空间预先建立 RustDesk TCP 映射。')
  signal.throwIfAborted()
  const app = spawn('rustdesk', ['--port-forward', rustdeskPeer(t, true)],
    { detached: true, stdio: 'ignore' })
  await once(app, 'spawn')
  app.unref()
  return { state: 'ui_requested', mapping: '127.0.0.1:' + t.port + ' → 127.0.0.1:22',
    note: '请在 RustDesk 中确认目标并建立映射，然后点击「连接已有隧道」。' }
}
