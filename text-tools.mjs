import { partsOf, sha256 } from './wire.mjs'

// Keep the two transports interchangeable. Text tools use the same verified
// pull/push operations and never interpolate filenames or text in a command.
const max = 1024 * 1024
const pageSize = 24000
function text(s, empty = false) {
  if (typeof s !== 'string' || (!empty && !s.length) || s.includes('\0') || !s.isWellFormed() || Buffer.byteLength(s) > max)
    throw new Error('请使用不超过 1 MiB 的 UTF-8 文本。')
  return s
}

export function textOperation(op, args) {
  const path = args.path
  if (partsOf(path)[0].toLowerCase() === '_dsh_results') throw new Error('任务记录目录保留给 vm_status')
  const label = {read:'读取',search:'搜索',write:'写入',apply_patch:'替换唯一匹配段落'}[op]
  const write = op === 'write', patch = op === 'apply_patch'
  const start = args.offset ?? 0
  if (!Number.isSafeInteger(start) || start < 0) throw new Error('文本偏移量无效。')
  if (op === 'search') {
    if (args.query === '') throw new Error('搜索内容不能为空。')
    text(args.query)
  }
  if (write) text(args.content,true)
  if (patch) { text(args.before); text(args.after,true) }
  const change = write || patch
  const revision = args.expectedSha256
  if (revision !== undefined && (typeof revision !== 'string' || !/^[0-9a-f]{64}$/.test(revision))) throw new Error('文件摘要无效。')
  const detail = label + ' Windows 工作区文件 ' + path + (change
    ? (patch || revision ? '（会修改已有文件）' : '（仅新建）') +
      (patch ? '\n原文\n' + args.before.slice(0,800) : '') +
      '\n写入内容（最多显示前 800 字符）\n' + (patch ? args.after : args.content).slice(0,800) : '')
  return {detail, async perform(request) {
    async function read() {
      const {meta,data} = await request({op:'pull',remote:path})
      if (meta.state !== 'downloaded' || meta.file !== path || !Buffer.isBuffer(data))
        throw new Error(meta.message || '文件响应不匹配。')
      if (data.length > max) throw new Error('文件超过 1 MiB，请用 vm_transfer 并指定 direction="pull"（旧版 vm_pull）。')
      return data
    }
    const replace = patch || revision !== undefined
    let content = args.content, prior
    if (!write || replace) {
      const data = await read()
      prior = sha256(data)
      if (revision !== undefined && prior !== revision) throw new Error('文件已变化，请重新读取。')
      let value
      try { value = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data) }
      catch { throw new Error('文件不是有效的 UTF-8 文本，可能是二进制文件或使用了其他编码。请用 vm_transfer 并指定 direction="pull"（旧版 vm_pull）下载。') }
      if (value.includes('\0')) throw new Error('文件包含空字符，可能是二进制文件。请用 vm_transfer 并指定 direction="pull"（旧版 vm_pull）下载。')
      // Paging offsets count UTF-16 code units. Never split an emoji across pages.
      const splitsPair = i => i > 0 && i < value.length && /[\uDC00-\uDFFF]/.test(value[i])
      if (splitsPair(start)) throw new Error('偏移量位于字符中间。请使用返回的 nextOffset。')
      if (op === 'read') {
        let end = Math.min(start+pageSize,value.length)
        if (splitsPair(end)) end--
        return {state:'read',path,sha256:prior,content:value.slice(start,end),
          nextOffset:end<value.length ? end : null}
      }
      if (op === 'search') {
        const matches=[]
        let pos=start
        while (matches.length<50 && (pos=value.indexOf(args.query,pos))>=0) {
          const left = Math.max(0,pos-60), right = pos+160
          matches.push({offset:pos,snippet:value.slice(splitsPair(left)?left-1:left,splitsPair(right)?right+1:right)})
          pos+=args.query.length
        }
        const more = pos >= 0 && value.indexOf(args.query,pos) >= 0
        return {state:'searched',path,sha256:prior,matches,nextOffset:more ? pos : null}
      }
      if (patch) {
        const i=value.indexOf(args.before)
        if (i<0 || value.lastIndexOf(args.before)!==i) throw new Error('原文必须恰好匹配一次。')
        content=text(value.slice(0,i)+args.after+value.slice(i+args.before.length),true)
      }
    }
    const body=Buffer.from(content)
    if (replace && sha256(await read()) !== prior) throw new Error('写入前文件已变化，已停止。')
    const {meta}=await request({op:'push',remote:path,replace},body)
    if (meta.state !== 'uploaded' || meta.fileSha256 !== sha256(body)) throw new Error(meta.message || '文件写入校验失败。')
    return {state:patch?'patched':'written',path,bytes:body.length,sha256:meta.fileSha256}
  }}
}
