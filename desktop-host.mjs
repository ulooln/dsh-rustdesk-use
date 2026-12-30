import { spawnSSH as spawn } from './control-platform.mjs'
import { Duplex } from 'node:stream'
import { sshBaseArgs } from './transport.mjs'
import { desktopPort, pairChannel } from './desktop-channel.mjs'

// OpenSSH direct-tcpip uses the verified host and account from this link.
// No desktop credentials, pairing code or test command appears in argv.
export async function pairDesktop(target, project, code, signal, launch = spawn) {
  signal.throwIfAborted()
  if (typeof code !== 'string' || !/^[0-9a-f]{32}$/i.test(code)) throw new Error('请输入桌面助手显示的 32 位一次性配对码。')
  const child = launch('ssh', [...sshBaseArgs(target), '-i',target.identityFile,'-o','BatchMode=yes',
    '-o','PreferredAuthentications=publickey','-W','127.0.0.1:' + desktopPort,'127.0.0.1'],
    {windowsHide:true, stdio:['pipe','pipe','pipe']})
  let log = '', channel
  const stream = Duplex.from({ readable:child.stdout, writable:child.stdin })
  stream.on('error', () => {})
  child.stdin.on('error', () => stream.destroy())
  child.stderr.on('data', chunk => { log = (log + chunk).slice(-1500) })
  child.once('error', () => stream.destroy())
  child.once('exit', () => { stream.destroy(); channel?.close() })
  function stop() {
    stream.destroy()
    if (child.exitCode === null && !child.killed) child.kill()
  }
  try {
    channel = await pairChannel(stream, code, signal)
    channel.signal.addEventListener('abort',stop,{once:true})
    const {meta} = await channel.request({op:'open',project},undefined,signal)
    signal.throwIfAborted()
    if (meta.state === 'blocked') throw Object.assign(new Error(meta.message),{blocked:true})
    if (meta.state !== 'ready' || meta.elevated === true || ['high','system'].includes(meta.integrity) || meta.os !== 'Windows' || !meta.root || !meta.user ||
        !Number.isInteger(meta.sessionId) || meta.sessionId <= 0 || meta.interactive !== true)
      throw new Error('Invalid desktop')
    return {...channel,cue:meta.cueProtocol===1 ? channel.cue : undefined,
      identity:typeof meta.desktopIdentity==='string' && /^[a-f0-9]{64}$/.test(meta.desktopIdentity) ? meta.desktopIdentity : undefined,
      machine:{user:meta.user, root:meta.root, hostname:meta.hostname, sessionId:meta.sessionId,
      elevated:false, integrity:['low','medium'].includes(meta.integrity) ? meta.integrity : 'unknown',
      helperVersion:typeof meta.helperVersion === 'string' && /^\d{1,6}\.\d{1,6}\.\d{1,6}(?:-beta\.\d{1,6})?$/.test(meta.helperVersion)
        ? meta.helperVersion : undefined,
      ...(!meta.workspaceExec && typeof meta.sandboxIssue==='string' && {sandboxIssue:meta.sandboxIssue.slice(0,180)}),
      ...(!meta.workspaceExec && meta.sandboxRetry===true && {sandboxRetry:true}),
      computerUse:meta.computerUse === true, computerProtocol:[2,3].includes(meta.computerProtocol) ? meta.computerProtocol : 1,
      observationProtocol:meta.computerProtocol===3 && meta.observationProtocol===1 ? 1 : 0,
      waitProtocol:meta.computerProtocol===3 && meta.waitProtocol===1 ? 1 : 0,
      locatorProtocol:meta.computerProtocol===3 && meta.locatorProtocol===1 ? 1 : 0,
      transitionProtocol:meta.computerProtocol===3 && meta.transitionProtocol===1 ? 1 : 0,
      performanceProtocol:meta.computerProtocol===3 && meta.performanceProtocol===1 ? 1 : 0,
      objectProtocol:meta.computerProtocol===3 && meta.objectProtocol===1 ? 1 : 0,
      pointerProtocol:meta.computerProtocol===3 && meta.pointerProtocol===1 ? 1 : 0,
      elementProtocol:meta.computerProtocol===3 && meta.elementProtocol===1 ? 1 : 0,
      activityProtocol:meta.computerProtocol===3 && meta.activityProtocol===1 ? 1 : 0,
      inputProtocol:meta.computerProtocol===3 && meta.inputProtocol===1 ? 1 : 0,
      applicationProtocol:meta.computerProtocol===3 && meta.applicationProtocol===1 ? 1 : 0,
      windowMessageProtocol:meta.computerProtocol===3 && meta.windowMessageProtocol===1 ? 1 : 0,
      workspaceExec:meta.workspaceExec === true, commandsWhenLocked:meta.commandsWhenLocked === true}}
  } catch (err) {
    channel?.close()
    stop()
    signal.throwIfAborted()
    if (err.blocked) throw err
    if (/administratively prohibited/i.test(log))
      throw new Error('SSH 账户不允许转发至本机桌面助手，请核对 OpenSSH 的 AllowTcpForwarding 和 PermitOpen。')
    throw new Error('桌面配对失败。请检查 SSH 转发权限，确认桌面助手正在等待配对，并使用新的配对码。')
  }
}
