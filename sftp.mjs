import { spawnSSH as spawn } from './control-platform.mjs'
import { sshBaseArgs } from './transport.mjs'

// OpenSSH's SFTP v3 subsystem. Keep a single request in flight, so progress
// reflects SSH_FXP_STATUS acknowledgements, even without a terminal.
const INIT=1, VERSION=2, OPEN=3, CLOSE=4, WRITE=6, FSTAT=8, STATUS=101, HANDLE=102, ATTRS=105
const WRITE_ONLY=2, APPEND=4, CREATE_NEW=8|32
export const sftpBlockSize = 8192
const u32 = value => { const b=Buffer.alloc(4); b.writeUInt32BE(value); return b }
const str = bytes => Buffer.concat([u32(bytes.length),bytes])
const failure = reason => Object.assign(new Error('SFTP '+reason), {sftpReason:reason})

// The interactive file panel and the installer share the pinned identity,
// never a stdin stream, request sequence or process lifetime.
export function startSftp(target, launch=spawn) {
  return launch('ssh', [...sshBaseArgs(target),'-i',target.identityFile,'-o','BatchMode=yes',
    '-o','PreferredAuthentications=publickey','-s','127.0.0.1','sftp'],
    {windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,LC_ALL:'C'}})
}

export async function sendSftp(target, path, bytes, offset, exists, signal, progress,
  {launch=spawn, idleMs=20000}={}) {
  signal.throwIfAborted()
  const child = startSftp(target,launch)
  let debug='', pending=Buffer.alloc(0), counter=0, timer, expired=false
  child.stderr.on('data',b=>{debug=(debug+b.toString()).slice(-2048)})
  child.stdin.on('error',()=>{})
  const exit=new Promise(resolve=>{
    child.once('error',()=>resolve(-1))
    child.once('close',resolve)
  })
  const stop=()=>{ child.stdin.destroy(); child.stdout.destroy(); if(child.exitCode===null) child.kill() }
  const watch=()=>{
    clearTimeout(timer)
    timer=setTimeout(()=>{expired=true;stop()},idleMs)
  }
  signal.addEventListener('abort',stop,{once:true})
  const chunks=child.stdout[Symbol.asyncIterator]()
  async function read(n) {
    while(pending.length<n){
      const {value,done}=await chunks.next()
      if(done)throw failure('连接已中断')
      pending=Buffer.concat([pending,value])
    }
    const b=pending.subarray(0,n)
    pending=pending.subarray(n)
    return b
  }
  async function request(op,expected,...args) {
    signal.throwIfAborted()
    if(expired)throw failure('等待响应超时')
    watch()
    const id=op===INIT?3:++counter
    const message=Buffer.concat([Buffer.from([op]),u32(id),...args])
    child.stdin.write(Buffer.concat([u32(message.length),message]))
    const length=(await read(4)).readUInt32BE()
    if(length<5||length>65536)throw failure('响应长度无效')
    const reply=await read(length)
    if(reply.readUInt32BE(1)!==id)throw failure('版本或响应序号不符')
    if(reply[0]===STATUS){
      const code=reply.readUInt32BE(5)
      if(code!==0)throw failure('服务器返回状态码 '+code)
    }
    if(reply[0]!==expected)throw failure('响应类型不符')
    return reply.subarray(5)
  }
  try {
    await request(INIT,VERSION)
    const name=Buffer.from('/'+path.replaceAll('\\','/'))
    const handle=await request(OPEN,HANDLE,str(name),u32(WRITE_ONLY|(exists?APPEND:CREATE_NEW)),u32(0))
    if(handle.length>260||handle.readUInt32BE()!==handle.length-4)throw failure('文件句柄无效')
    const attrs=await request(FSTAT,ATTRS,handle)
    if(!(attrs.readUInt32BE()&1)||attrs.readBigUInt64BE(4)!==BigInt(offset))throw failure('续传位置已变化')
    for(let at=offset;at<bytes.length;) {
      const data=bytes.subarray(at,at+sftpBlockSize)
      await request(WRITE,STATUS,handle,u32(0),u32(at),str(data))
      at+=data.length
      progress(at)
    }
    await request(CLOSE,STATUS,handle)
    child.stdin.end()
    if(await exit!==0||expired)throw failure('结束状态异常')
  } catch (err) {
    signal.throwIfAborted()
    if(!expired)await Promise.race([exit,new Promise(resolve=>setTimeout(resolve,100))])
    signal.throwIfAborted()
    if(/Host key verification failed|IDENTIFICATION HAS CHANGED|Permission denied \(|REVOKED/.test(debug))
      throw Object.assign(failure('身份或主机密钥验证失败'),{loginMethods:true})
    if(expired)throw failure('等待响应超时')
    if(/subsystem request failed/i.test(debug))throw failure('子系统不可用')
    throw err.sftpReason?err:failure('连接或响应异常')
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort',stop)
    stop()
  }
}
