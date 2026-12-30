import { win32 } from 'node:path'
import { startSftp } from './sftp.mjs'

// SFTP v3. Multiple 32 KiB requests can be in flight, including directory
// requests while a transfer is active. Match replies by id, never by order.
const INIT = 1,
  VERSION = 2,
  OPEN = 3,
  CLOSE = 4,
  READ = 5,
  WRITE = 6,
  LSTAT = 7,
  OPENDIR = 11,
  READDIR = 12,
  REMOVE = 13,
  MKDIR = 14,
  RMDIR = 15,
  REALPATH = 16,
  RENAME = 18,
  STATUS = 101,
  HANDLE = 102,
  DATA = 103,
  NAME = 104,
  ATTRS = 105
const error = (message, code = 'SFTP') => Object.assign(new Error('SFTP · ' + message), { code })
const interrupted = (message) => Object.assign(error(message), { retryable: true })
const invalid = () => error('响应格式无效。')
const u32 = (v) => {
  const b = Buffer.alloc(4)
  b.writeUInt32BE(v)
  return b
}
const u64 = (v) => {
  const b = Buffer.alloc(8)
  b.writeBigUInt64BE(BigInt(v))
  return b
}
const string = (v) => {
  const b = Buffer.from(v)
  return Buffer.concat([u32(b.length), b])
}
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const statuses = [
  null,
  ['文件结束', 'EOF'],
  ['文件或目录不存在', 'ENOENT'],
  ['登录账户没有权限', 'EACCES'],
  ['操作失败，请检查同名文件、占用、磁盘空间及目录权限。'],
  ['无效请求'],
  ['未连接'],
  ['连接中断'],
  ['服务器不支持该操作'],
]
function reader(buf) {
  let at = 0
  function take(n) {
    if (at + n > buf.length) throw invalid()
    const b = buf.subarray(at, at + n)
    at += n
    return b
  }
  const num = () => take(4).readUInt32BE()
  const bytes = () => take(num())
  function text() {
    try {
      return decoder.decode(bytes())
    } catch {
      throw invalid()
    }
  }
  function attrs() {
    const flags = num()
    const size = flags & 1 ? Number(take(8).readBigUInt64BE()) : 0
    if (!Number.isSafeInteger(size)) throw invalid()
    if (flags & 2) take(8)
    const type = flags & 4 ? num() & 0xf000 : 0
    const time = flags & 8 ? take(8).readUInt32BE(4) * 1000 : 0
    if (flags & 0x80000000)
      for (let i = num(); i; i--) {
        bytes()
        bytes()
      }
    return { size, time, dir: type === 0x4000, blocked: type !== 0x4000 && type !== 0x8000 }
  }
  function entries() {
    const result = []
    const count = num()
    if (count > 16384) throw invalid()
    for (let i = 0; i < count; i++) {
      const name = text()
      bytes() // longname is display text, not a canonical path
      result.push({ name, ...attrs() })
    }
    return result
  }
  return { bytes, attrs, entries, num }
}

function transport(child, signal, timeout, onClose) {
  const pending = new Map()
  let seq = 0,
    buffer = Buffer.alloc(0),
    failure,
    diagnostic = ''
  function stop(reason = error('文件连接已关闭。')) {
    if (failure) return
    failure = reason
    signal.removeEventListener('abort', abort)
    for (const p of pending.values()) {
      clearTimeout(p.timer)
      p.reject(reason)
    }
    pending.clear()
    child.stdin.destroy()
    if (child.exitCode === null) child.kill()
    onClose()
  }
  function lost() {
    const refused = /subsystem request failed|verification failed|Permission denied|HAS CHANGED/i.test(diagnostic)
    stop(
      (refused ? error : interrupted)(
        /subsystem request failed/i.test(diagnostic)
          ? 'Windows 未启用 SFTP 子系统。'
          : /verification failed|Permission denied|HAS CHANGED/i.test(diagnostic)
            ? 'SSH 登录或主机验证失败，请重新连接。'
            : '连接已中断，请刷新目录。',
      ),
    )
  }
  const abort = () => stop(error('当前连接已失效。'))
  signal.addEventListener('abort', abort, { once: true })
  child.stderr.on('data', (chunk) => {
    diagnostic = (diagnostic + chunk).slice(-2048)
  })
  child.once('error', lost).once('close', lost)
  child.stdin.on('error', lost)
  child.stdout.on('error', lost)
  child.stdout.on('data', (b) => {
    if (failure) return
    try {
      buffer = buffer.length ? Buffer.concat([buffer, b]) : b
      while (buffer.length >= 4) {
        const len = buffer.readUInt32BE()
        if (len < 5 || len > 1024 * 1024) throw invalid()
        if (buffer.length < len + 4) return
        const packet = buffer.subarray(4, 4 + len)
        buffer = buffer.subarray(4 + len)
        const version = packet[0] === VERSION
        const id = version ? 0 : packet.readUInt32BE(1)
        const p = pending.get(id)
        if (!p || (version && packet.readUInt32BE(1) !== 3)) throw invalid()
        const r = reader(packet.subarray(5))
        const status = packet[0] === STATUS ? r.num() : 0
        if (!status && packet[0] !== p.expected) throw invalid()
        pending.delete(id)
        clearTimeout(p.timer)
        if (status) p.reject(error(...(statuses[status] || ['服务器状态码 ' + status])))
        else p.resolve(r)
      }
    } catch {
      stop(invalid())
    }
  })
  function request(op, expected, ...args) {
    if (failure) return Promise.reject(failure)
    if (pending.size >= 96) return Promise.reject(error('请求过多，请稍后重试。'))
    const id = op === INIT ? 0 : ++seq
    const data = Buffer.concat([Buffer.from([op]), u32(op === INIT ? 3 : id), ...args])
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => stop(interrupted('等待服务器回执超时，操作结果请刷新核对。')), timeout)
      pending.set(id, { resolve, reject, expected, timer })
      child.stdin.write(Buffer.concat([u32(data.length), data]))
    })
  }
  return { request, stop }
}

export function sftpFiles(target, signal, { launch, timeout = 45000, encodePath } = {}) {
  const encode = encodePath ?? ((path) => '/' + path.replaceAll('\\', '/'))
  const key = (p) => string(encode(p))
  let current
  async function socket() {
    signal.throwIfAborted()
    if (!current) {
      const conn = transport(startSftp(target, launch), signal, timeout, () => {
        if (current === conn) current = null
      })
      current = conn
      conn.ready = conn.request(INIT, VERSION)
    }
    const conn = current
    await conn.ready
    return conn.request
  }
  async function command(op, reply, ...args) {
    return (await socket())(op, reply, ...args)
  }
  function token(response) {
    const h = response.bytes()
    if (!h.length || h.length > 256) throw invalid()
    return string(h)
  }
  return {
    paths: win32,
    async home() {
      const path = (await command(REALPATH, NAME, string('.'))).entries()[0]?.name
      if (!path || !/^\/?[a-z]:[\\/]/i.test(path)) throw error('无法确定 Windows 用户目录。')
      return win32.normalize(path.replace(/^\//, ''))
    },
    async stat(p) {
      return (await command(LSTAT, ATTRS, key(p))).attrs()
    },
    async *batches(p) {
      const req = await socket()
      const handle = token(await req(OPENDIR, HANDLE, key(p)))
      try {
        while (true) {
          let reply
          try {
            reply = await req(READDIR, NAME, handle)
          } catch (e) {
            if (e.code === 'EOF') break
            throw e
          }
          const batch = reply.entries()
          if (!batch.length) throw invalid()
          yield batch.filter((f) => f.name !== '.' && f.name !== '..')
        }
      } finally {
        await req(CLOSE, STATUS, handle)
      }
    },
    async list(p) {
      const entries = []
      for await (const batch of this.batches(p)) {
        entries.push(...batch)
        if (entries.length > 100000) throw error('此目录超过 100,000 项。可从上级目录选择整个文件夹传输。')
      }
      return entries
    },
    async open(p, write) {
      // Handles are bound to one connection. A failed write is never replayed
      // on a new ssh process, even if the next directory refresh reconnects.
      const req = await socket()
      // Resumed writes use explicit 64-bit offsets, never APPEND, TRUNC or CREATE.
      const h = token(await req(OPEN, HANDLE, key(p), u32(write === 'resume' ? 2 : write ? 2 | 8 | 32 : 1), u32(0)))
      return {
        async read(offset, n) {
          const chunks = []
          while (n > 0) {
            const b = (await req(READ, DATA, h, u64(offset), u32(n))).bytes()
            if (!b.length || b.length > n) throw error('读取长度异常，请检查源文件。')
            chunks.push(b)
            n -= b.length
            offset += b.length
          }
          return chunks.length === 1 ? chunks[0] : Buffer.concat(chunks)
        },
        write: (offset, bytes) => req(WRITE, STATUS, h, u64(offset), string(bytes)),
        close: () => req(CLOSE, STATUS, h),
      }
    },
    mkdir: (p) => command(MKDIR, STATUS, key(p), u32(0)),
    rename: (a, b) => command(RENAME, STATUS, key(a), key(b)),
    // Used exclusively for our own temporary parts and recycle receipts.
    remove: (p, dir) => command(dir ? RMDIR : REMOVE, STATUS, key(p)),
    close: () => current?.stop(),
  }
}
