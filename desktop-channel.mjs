import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { connect, createServer } from 'node:tls'
import { encode, receive, MAX_FILE } from './wire.mjs'

// A single live TLS channel, established with a fresh 128-bit key entered
// through the trusted panel. Never accept a client-supplied address or port.
export const desktopPort = 49579
const identity = 'dsh-desktop-v1'
const options = {
  minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2',
  ciphers: 'ECDHE-PSK-CHACHA20-POLY1305'
}
const maxPacket = MAX_FILE + 512 * 1024
export const pairingCode = () => randomBytes(16).toString('hex').toUpperCase()

function key(code) {
  if (typeof code !== 'string' || !/^[0-9a-f]{32}$/i.test(code)) throw new Error('请输入桌面助手显示的 32 位一次性配对码。')
  return Buffer.from(code, 'hex')
}

export async function* packets(socket) {
  let buffer = Buffer.alloc(4), position = 0, header = true
  for await (const chunk of socket) {
    for (let offset = 0; offset < chunk.length;) {
      const n = chunk.copy(buffer, position, offset)
      position += n
      offset += n
      if (position !== buffer.length) continue
      position = 0
      if (header) {
        const size = buffer.readUInt32BE()
        if (!size || size > maxPacket) throw new Error('桌面消息长度无效。')
        buffer = Buffer.alloc(size)
      } else {
        yield await receive([buffer])
        buffer = Buffer.alloc(4)
      }
      header = !header
    }
  }
  if (!header || position) throw new Error('桌面消息不完整。')
}

export function writePacket(socket, packet) {
  const size = Buffer.alloc(4)
  size.writeUInt32BE(packet.length)
  socket.write(size)
  socket.write(packet)
}

// The listener is closed after one successful handshake or expiry. Clients
// that haven't authenticated when the pairing window closes are discarded.
export async function listenForPair(code, accept, expired, { port = desktopPort, ttl = 120000 } = {}) {
  const secret = key(code)
  let waiting = true, timer
  const server = createServer({ ...options, handshakeTimeout: 8000,
    pskCallback: (_, name) => waiting && name === identity ? secret : null
  }, socket => {
    if (!waiting) return socket.destroy()
    stop()
    socket.on('error', () => {})
    Promise.resolve().then(() => accept(socket)).catch(() => socket.destroy())
  })
  function stop() {
    if (!waiting) return
    waiting = false
    secret.fill(0)
    clearTimeout(timer)
    server.close()
  }
  server.maxConnections = 4
  server.listen({host:'127.0.0.1', port, exclusive:true})
  await once(server,'listening')
  server.on('error', () => { if (waiting) { stop(); expired() } })
  timer = setTimeout(() => { stop(); expired() }, ttl)
  return { stop, port: server.address().port }
}

export async function pairChannel(stream, code, signal) {
  const secret = key(code)
  // Only the PSK cipher suite is enabled. Authentication uses the one-time
  // key, with no certificates or DNS hostnames in this protocol.
  const socket = connect({ ...options, socket: stream, checkServerIdentity: () => undefined,
    pskCallback: () => ({ psk: secret, identity }) })
  const reader = packets(socket)
  const closed = new AbortController()
  const close = () => { closed.abort(); socket.destroy() }
  let busy = false
  socket.on('error', close)
  socket.once('close', close)
  socket.once('end', close)
  try {
    signal.throwIfAborted()
    await once(socket,'secureConnect',{signal})
  } catch (err) {
    close()
    throw err
  } finally { secret.fill(0) }
  async function request(meta, data, signal) {
    if (busy) throw Object.assign(new Error('桌面正在执行另一项测试，请等它完成后再试。'), {beforeLaunch:true})
    signal.throwIfAborted()
    if (closed.signal.aborted) throw new Error('桌面已断开，请重新配对。')
    const packet = encode(meta, data)
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(((meta.seconds ?? 120) + 30) * 1000)])
    busy = true
    deadline.addEventListener('abort',close,{once:true})
    try {
      writePacket(socket, packet)
      const frame = await reader.next()
      if (frame.done) throw new Error('桌面已断开。')
      return frame.value
    } catch (err) {
      close()
      deadline.throwIfAborted()
      throw err
    } finally {
      busy = false
      deadline.removeEventListener('abort',close)
    }
  }
  return { request, close, signal:closed.signal }
}
