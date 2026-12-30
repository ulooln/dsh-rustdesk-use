import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { lstat, mkdir, open } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { identifier } from './wire.mjs'
import { openSSH } from './control-platform.mjs'

export const hostAlias = target => 'dsh-vm-' + identifier(target.name)
const types = { ED25519: 'ed25519', RSA: 'rsa', ECDSA: 'ecdsa' }

// Only OpenSSH's explicit unknown-host diagnostic may initiate enrollment.
export function unknownKeyType(stderr, target) {
  if (/IDENTIFICATION HAS CHANGED|REVOKED|Offending .*key/i.test(stderr)) return
  const match = /^No (ED25519|ECDSA|RSA) host key is known for (\S+) and you have requested strict checking\.\s*$/m.exec(stderr)
  if (match?.[2] === hostAlias(target) && /Host key verification failed/i.test(stderr)) return match[1]
}

function run(command, args, signal, input = '') {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const child = execFile(openSSH(command), args, {
      windowsHide: true, timeout: 20000, signal, maxBuffer: 65536, env: { ...process.env, LC_ALL: 'C' }
    }, (error, stdout, stderr) => {
      if (error) {
        if (command === 'ssh-keygen' && args[0] === '-F' && error.code === 1 && !stderr.trim() && !stdout.trim())
          return resolve('')
        reject(new Error(error.code === 'ENOENT' ? '缺少 OpenSSH 组件 ' + command + '。'
          : command === 'ssh-keyscan' ? '未能从当前隧道读取 SSH 主机公钥，请检查隧道与 SSH 服务。'
          : '无法核对 SSH 主机公钥，请检查 known_hosts 和 OpenSSH 配置。'))
      } else resolve(stdout.trim())
    })
    child.stdin.on('error', err => { if (err.code !== 'EPIPE') reject(err) })
    child.stdin.end(input)
  })
}

async function scan(port, kind, signal) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || !Object.hasOwn(types, kind))
    throw new Error('无效的 SSH 主机参数。')
  // Query only this connection's existing local RustDesk port.
  const text = await run('ssh-keyscan', ['-T', '12', '-p', String(port), '-t', types[kind], '127.0.0.1'], signal)
  const rows = text.split(/\r?\n/).filter(s => s && !s.startsWith('#'))
  const fields = rows[0]?.trim().split(/\s+/)
  if (rows.length !== 1 || fields.length !== 3 ||
      !/^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(256|384|521))$/.test(fields[1]) ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(fields[2])) throw new Error('SSH 主机公钥格式异常。')
  const key = fields[1] + ' ' + fields[2]
  const info = await run('ssh-keygen', ['-l', '-E', 'sha256', '-f', '-'], signal, key + '\n')
  const fingerprint = info.split(/\s+/)[1]
  if (!/^SHA256:[\w+/]{43}$/.test(fingerprint) || !info.endsWith('(' + kind + ')'))
    throw new Error('SSH 主机公钥类型或指纹异常。')
  return { key, fingerprint }
}

const systemDirectory = process.platform==='win32' ? join(process.env.ProgramData || 'C:\\ProgramData','ssh') : '/etc/ssh'
export function createHostKeys(directory = join(homedir(), '.ssh'), system = systemDirectory) {
  const file = join(directory, 'known_hosts')
  async function *records(alias, signal) {
    const paths = [file, file + '2']
    if (system) paths.push(join(system, 'ssh_known_hosts'), join(system, 'ssh_known_hosts2'))
    for (const path of paths) {
      let info
      try { info = await lstat(path) }
      catch (err) { if (err.code === 'ENOENT') continue; throw err }
      if (!info.isFile()) throw new Error('请人工核对 SSH 主机记录文件 ' + path)
      const found = await run('ssh-keygen', ['-F', alias, '-f', path], signal)
      if (found) yield found
    }
  }
  async function requireNew(alias, signal) {
    for await (const _ of records(alias,signal))
      throw new Error('已有 ' + alias + ' 的 SSH 主机记录，请核对指纹后重试。未覆盖现有记录。')
  }
  return {
    // Win32 has no OpenSSH ControlMaster. Use the same OpenSSH alias lookup
    // (including hashed entries) and allow only exact, plain known host keys.
    async pinnedKeys(target,signal) {
      const keys=new Map()
      for await (const found of records(hostAlias(target),signal)) {
        for (const line of found.split(/\r?\n/)) {
          if (!line.trim() || line.trimStart().startsWith('#')) continue
          const [hosts,type,key]=line.trim().split(/\s+/)
          if (hosts.startsWith('@') || !/^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(256|384|521))$/.test(type) ||
              !key || !/^[A-Za-z0-9+/]+={0,2}$/.test(key))
            throw new Error('SSH 主机记录被撤销或需要证书验证，请先用 OpenSSH 核对并配置登录密钥。')
          keys.set(key,type)
        }
      }
      if (!keys.size) throw new Error('未找到受信任的 SSH 主机公钥，请先重新连接并核对指纹。')
      return keys
    },
    async inspect(target, kind, signal) {
      const alias = hostAlias(target)
      await requireNew(alias, signal)
      return { alias, kind, ...await scan(target.port, kind, signal) }
    },
    async save(target, candidate, signal) {
      const alias = hostAlias(target)
      const current = await scan(target.port, candidate.kind, signal)
      if (alias !== candidate.alias || current.key !== candidate.key || current.fingerprint !== candidate.fingerprint)
        throw new Error('确认期间 SSH 主机指纹已变化，已停止连接，未保存公钥。')
      await mkdir(directory, { recursive: true, mode: 0o700 })
      await requireNew(alias, signal)
      signal.throwIfAborted()
      const flags = constants.O_RDWR | constants.O_CREAT | constants.O_APPEND | (constants.O_NOFOLLOW ?? 0)
      const handle = await open(file, flags, 0o600)
      try {
        const info = await handle.stat()
        if (!info.isFile() || info.nlink !== 1) throw new Error('known_hosts 文件异常，无法写入。')
        const end = Buffer.alloc(1)
        if (info.size) await handle.read(end, 0, 1, info.size - 1)
        const prefix = info.size && end[0] !== 10 ? '\n' : ''
        signal.throwIfAborted()
        await handle.appendFile(prefix + alias + ' ' + candidate.key + '\n')
        await handle.sync()
      } finally { await handle.close() }
    }
  }
}
