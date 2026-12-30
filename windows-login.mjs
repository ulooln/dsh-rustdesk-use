import { createHostKeys } from './hostkey.mjs'
import { loginUser } from './transport.mjs'
import { decodeStderr } from './diagnostic.mjs'

// Enrollment only. Windows OpenSSH has no ControlMaster. Keep a single
// authenticated connection for the inspection and any approved follow-up.
// No shell, credentials or connection are exposed through the model tools.
export async function connectWindows(target,password,signal,hostKeys=createHostKeys()) {
  signal.throwIfAborted()
  const username=loginUser(target.user)
  const pins=await hostKeys.pinnedKeys(target,signal)
  const algorithms=[...new Set([...pins.values()].flatMap(type=>
    type==='ssh-rsa' ? ['rsa-sha2-512','rsa-sha2-256'] : [type]))]
  const {default:ssh2}=await import('./vendor/ssh2.cjs').catch(()=>{
    throw new Error('Windows 登录组件加载失败。请重新安装完整的插件包或使用已有的 SSH 私钥。')
  })
  signal.throwIfAborted()
  const client=new ssh2.Client()
  const secret=Buffer.from(password,'utf8')
  password=undefined
  let verified=false,attempted=false,closed=false,pending
  function lost() {
    closed=true
    pending?.()
  }
  function close() {
    if (closed) return
    lost()
    client.destroy()
  }
  client.on('close',lost)
  client.on('error',close)
  try {
    await new Promise((resolve,reject)=>{
      const abort=()=>reject(signal.reason)
      const done=error=>{
        signal.removeEventListener('abort',abort)
        client.off('close',disconnected)
        client.off('error',failed)
        if (error) reject(error)
        else resolve()
      }
      const disconnected=()=>done(new Error('首次配置时 SSH 连接已关闭，请重新连接。'))
      const failed=err=>done(new Error(
        err.level==='client-authentication' ? 'Windows 登录失败。请核对用户名、账户密码和 SSH 密码登录设置。' :
        err.level==='client-timeout' ? 'Windows 主控端等待 SSH 登录超时，请检查隧道和 SSH 服务。' :
        !verified ? 'SSH 主机指纹校验失败或无法协商受信任的主机密钥。未发送密码。' :
        'Windows 主控端 SSH 登录中断，请重新连接。'))
      signal.addEventListener('abort',abort,{once:true})
      client.once('ready',()=>done())
      client.once('error',failed)
      client.once('close',disconnected)
      try {
        client.connect({
          host:'127.0.0.1',port:target.port,username,
          algorithms:{serverHostKey:algorithms},
          hostVerifier:key=>(verified=pins.has(key.toString('base64'))),
          authHandler() {
            if (!verified || attempted || signal.aborted) return false
            attempted=true
            return {type:'password',username,password:secret}
          },
          readyTimeout:40000,keepaliveInterval:15000,keepaliveCountMax:3
        })
      } catch { failed({}) }
    })
    signal.throwIfAborted()
    if (!verified || !attempted || closed) throw new Error('无法确认 SSH 登录结果。')
  } catch (error) {
    close()
    throw error
  } finally {
    secret.fill(0)
  }

  function run(script,phase,active) {
    active.throwIfAborted()
    if (closed || pending) throw new Error('原 SSH 登录连接已失效，请重新连接。')
    return new Promise((resolve,reject)=>{
      const started=performance.now()
      const out=[],err=[]
      let total=0
      const lostStep=()=>finish({code:255})
      const abort=()=>finish({code:255})
      const timer=setTimeout(()=>finish({code:255,killed:true}),45000)
      pending=lostStep
      active.addEventListener('abort',abort,{once:true})
      function finish(error) {
        if (pending!==lostStep) return
        pending=undefined
        clearTimeout(timer)
        active.removeEventListener('abort',abort)
        if (error) close()
        if (active.aborted) return reject(active.reason)
        resolve({err:error,stdout:Buffer.concat(out),stderr:decodeStderr(Buffer.concat(err)),
          elapsed:performance.now()-started,phase})
      }
      const collect=chunks=>data=>{
        if (pending!==lostStep) return
        total+=data.length
        if (total>65536) return finish({code:'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'})
        chunks.push(data)
      }
      try {
        client.exec('powershell.exe -NoLogo -NoProfile -NonInteractive -Command -',(error,stream)=>{
          if (error) return lostStep()
          stream.on('error',lostStep)
          if (pending!==lostStep) return stream.destroy()
          stream.on('data',collect(out))
          stream.stderr.on('data',collect(err))
          stream.on('close',code=>finish(code===0?null:{code:code??255}))
          stream.end(script)
        })
      } catch { lostStep() }
    })
  }
  return {run,close,alive:()=>!closed}
}
