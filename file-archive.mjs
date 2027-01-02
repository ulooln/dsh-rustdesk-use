import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { runSSH } from './transport.mjs'
import { archiveCommand } from './deploy.mjs'
import { zipWorker } from './file-zip.mjs'

export const temporary = (store, base) => store.paths.join(base, '.dsh-' + randomUUID() + '.part')
const reasons = {
  LINK: '包含链接或特殊文件。',
  NAME: '文件名不兼容 Windows，或同一目录有大小写重名。',
  CHANGED: '源文件或压缩包已变化。',
  CHECKSUM: '校验失败。',
  PATH: '压缩包路径无效。',
  LIMIT: '超过 ZIP 目录限制（100 万项、512 层或 192 MiB 目录索引）。',
  INVALID: '内部 ZIP 数据不完整。',
  ENOSPC: '磁盘空间不足，请检查两端可用空间。',
  EACCES: '无权访问源文件或临时目录。',
  EPERM: '权限不足或文件被占用。',
  ENOENT: '文件不存在或路径已变化。',
  EEXIST: '目标已存在。',
  STOP: '操作已取消。',
}

// The Windows runner consumes a fixed, self-contained module on stdin. Only
// the operator panel builds the job. The shell never sees a selected path.
const main = String.raw`
const args=JSON.parse(Buffer.from(DATA,'base64').toString('utf8'))
let next=0,closed=false
process.stdout.on('error',()=>{closed=true})
const exists=async p=>{try{await fs.lstat(p);return true}catch(e){if(e.code==='ENOENT')return false;throw e}}
async function progress(count,bytes,size,stage='packing'){
 if(Date.now()<next&&!closed)return
 while(true){
  if(closed)throw new Error('STOP')
  console.log('ZIP_PROGRESS',count,bytes,size,stage)
  if(await exists(args.lease))break
  if(!await exists(args.paused)&&!await exists(args.lease))throw new Error('STOP')
  await new Promise(r=>setTimeout(r,480))
 }
 next=Date.now()+480
}
try{
 const result=await zipWorker(args,progress)
 console.log('ZIP_DONE',JSON.stringify(result))
}catch(e){
 const reason=e.code||e.message
 console.log('ZIP_FAILED',/^[A-Z_]{2,24}$/.test(reason)?reason:'INVALID')
}
`

export function windowsZip(target, runner, io, signal, run = runSSH, idleMs = 90000) {
  return async (task, report, job) => {
    const dir = io.paths.dirname(task.output)
    const marker = () => io.paths.join(dir, '.dsh-' + randomUUID() + '.part')
    const lease = marker(),
      paused = marker()
    const command = archiveCommand(runner)
    const code = await readFile(new URL('./file-zip.mjs', import.meta.url), 'utf8')
    const data = Buffer.from(JSON.stringify({ ...task, lease, paused })).toString('base64')
    const input = code + '\nconst DATA="' + data + '"\n' + main
    // One small lease for the operation. No status traffic per file. Renaming
    // the lease pauses or resumes locally on Windows, removing it cancels.
    const flag = await io.open(lease, true)
    await flag.close()
    let at = lease,
      pending = '',
      transition
    const controller = new AbortController()
    const combined = AbortSignal.any([signal, controller.signal])
    // Overall runtime depends on the volume of data. Bound silence instead,
    // including a stalled SSH launch. A paused worker still sends heartbeats.
    let silent = false
    const watchdog = setTimeout(() => {
      silent = true
      controller.abort()
    }, idleMs)
    function observe(chunk) {
      pending += chunk.toString('ascii')
      const lines = pending.split('\n')
      pending = lines.pop()
      for (const line of lines) {
        const m = /^ZIP_PROGRESS (\d+) (\d+) (\d+) (packing|checking|extracting|resuming)\r?$/.exec(line)
        if (!m) continue
        watchdog.refresh()
        report(+m[1], +m[2], +m[3], m[4])
        const to = job.cancel ? null : job.paused ? paused : lease
        if (at && at !== to && !transition) {
          transition = (to ? io.rename(at, to) : io.remove(at, false))
            .then(
              () => {
                at = to
              },
              () => controller.abort(),
            )
            .finally(() => {
              transition = undefined
            })
        }
      }
    }
    try {
      const { stdout } = await run(target, command, input, combined, 12 * 3600000, 8 * 1024 * 1024, observe)
      const line = stdout.toString().trim().split(/\r?\n/).at(-1)
      if (line === 'DSH_TOKEN_CHANGED') throw new Error('SSH 登录身份已变化，请断开后重新连接。')
      if (line.startsWith('ZIP_FAILED ')) throw new Error(line.slice(11))
      if (!line.startsWith('ZIP_DONE '))
        throw Object.assign(new Error('未收到 Windows 压缩任务的完成回执。'), { interrupted: true })
      const result = JSON.parse(line.slice(9))
      const valid = (hash) => typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash)
      if (task.op === 'proof') {
        if (
          !valid(result.hash) ||
          !Number.isSafeInteger(result.bytes) ||
          result.bytes < 0 ||
          (task.prefix != null && !valid(result.prefix))
        )
          throw new Error('INVALID')
        return result
      }
      if (task.op === 'pack' && (!valid(result.zipHash) || !valid(result.sourceHash))) throw new Error('INVALID')
      for (const k of ['entries', 'bytes', 'size', 'start'])
        if (!Number.isSafeInteger(result[k]) || result[k] < 0) throw new Error('INVALID')
      if (result.entries < 1 || result.entries > 1000000 || result.start >= result.size) throw new Error('INVALID')
      return result
    } catch (error) {
      if (silent)
        throw Object.assign(
          new Error(
            'Windows 连续 ' +
              Math.ceil(idleMs / 1000) +
              ' 秒未返回进度。请检查 SSH 连接和磁盘状态，核实暂存文件后重试。',
          ),
          { interrupted: true },
        )
      throw error
    } finally {
      clearTimeout(watchdog)
      await transition
      if (at) await io.remove(at, false).catch(() => {})
    }
  }
}

export async function archiveStep(store, task, j, checkpoint) {
  await checkpoint()
  const report = (count, bytes, size, stage = 'packing') => {
    j.state = stage
    if (stage === 'resuming') {
      j.checkedBytes = bytes
      return
    }
    j.processed = count
    if (stage === 'packing') {
      j.rawBytes = bytes
      j.packedBytes = size
    }
    if (stage === 'checking') j.checkedBytes = size
    if (stage === 'extracting') j.extractedBytes = bytes
  }
  j.state = task.op === 'proof' ? 'resuming' : task.op === 'pack' ? 'packing' : 'checking'
  if (task.op !== 'proof') j.processed = 0
  j.checkedBytes = 0
  try {
    if (store.archive) return await store.archive(task, report, j)
    const step = async (...args) => {
      report(...args)
      await checkpoint()
    }
    return await zipWorker(task, step)
  } catch (e) {
    const reason = (!e.code && e.message) || '请核对运行器和目录权限。'
    const remote = task.op === 'unpack' ? j.to === 1 : store.archive
    const side = remote ? '目标机' : '本机'
    const stage = { packing: '压缩', checking: '回读校验', extracting: '解压', resuming: '续传校验' }[j.state] || 'ZIP'
    const detail =
      e.message === 'CHECKSUM' && task.op === 'unpack'
        ? j.state === 'extracting'
          ? 'ZIP 内容长度或 CRC 不符。'
          : 'ZIP 长度或完整 SHA-256 与打包记录不符。'
        : reasons[e.code] || reasons[e.message]
    const diagnostic = side + ' · ' + stage + '失败，'
    throw Object.assign(new Error(diagnostic + (detail || reason)), {
      resumeDetail: detail ? diagnostic + detail : undefined,
      interrupted: e.interrupted || e.sshInterrupted,
      retryable:
        e.retryable || (e.sshInterrupted && e.sshSession) || ['ECONNRESET', 'ETIMEDOUT', 'EPIPE'].includes(e.code),
    })
  }
}
