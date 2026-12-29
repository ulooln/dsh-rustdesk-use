// Opt-in Windows benchmark. Use this same script with each trusted checkout.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath, pathToFileURL } from 'node:url'

if (process.argv[2]==='--compare') {
  const [a,b]=await Promise.all(process.argv.slice(3,5).map(async file=>JSON.parse(await readFile(file,'utf8')).summary))
  assert.ok(a && b && a.count===b.count && a.count>0,'Use two reports with equal sample counts')
  const fields=['getAccessibilityTree','screenshot','click']
  let oldTotal=0,newTotal=0
  const table={}
  const change=(before,after)=>({beforeMs:before,afterMs:after,reduction:(100*(1-after/before)).toFixed(1)+'%'})
  for(const key of fields) {
    oldTotal+=a[key].total
    newTotal+=b[key].total
    table[key]=change(a[key].median,b[key].median)
  }
  table.operationsTotal=change(oldTotal,newTotal)
  console.log(a.version,'->',b.version,'samples per method:',a.count)
  console.table(table)
  process.exit(0)
}

const {VM_TEST_DESKTOP,VM_TEST_NATIVE_CUA,VM_TEST_DIR,SystemRoot}=process.env
assert.ok(process.platform==='win32' && VM_TEST_DESKTOP==='1' && VM_TEST_NATIVE_CUA,
  'Use an unlocked Windows test desktop with VM_TEST_DESKTOP=1 and VM_TEST_NATIVE_CUA')
const root=resolve(process.argv[2]??'.')
const count=Number(process.argv[3]??10)
assert.ok(Number.isInteger(count) && count>0 && count<=100)
const load=name=>import(pathToFileURL(join(root,name+'.mjs')))
const {serveDesktop}=await load('desktop-helper')
const {encode,sha256}=await load('wire')
const {computerAction,listenForPair,pairingCode,pairChannel}=await load('desktop-channel')
const {createComputerUse}=await load('computer-use')
const dir=await mkdtemp(join(VM_TEST_DIR||tmpdir(),'cua-bench-'))
const exe=join(dir,'CuaBench.exe')
execFileSync(join(SystemRoot,'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),[
  '/nologo','/target:exe','/out:'+exe,'/reference:System.Windows.Forms.dll','/reference:System.Drawing.dll',
  fileURLToPath(new URL('../test/show-window.cs',import.meta.url))],{windowsHide:true})
const child=spawn(exe,['Dsh.Cua.Bench.'+process.pid,'probe'],{windowsHide:true})
const rows=createInterface({input:child.stdout})[Symbol.asyncIterator]()
const signal=AbortSignal.timeout(600000)
const code=pairingCode(),project='bench',samples={}
let channel,server
try {
  const handle=(await rows.next()).value
  assert.match(handle,/^\d+$/)
  server=await listenForPair(code,s=>serveDesktop(s,{run:async()=>encode({state:'ready'}),
    sandbox:async()=>null,nativeLocations:[resolve(VM_TEST_NATIVE_CUA)]}),()=>{},{port:0,ttl:15000})
  const start=performance.now()
  channel=await pairChannel(connect(server.port,'127.0.0.1'),code,signal)
  const {meta:machine}=await channel.request({op:'open',project},undefined,signal)
  assert.equal(machine.state,'ready',machine.message)
  const openMs=performance.now()-start
  const appId=sha256(Buffer.from(exe)).slice(0,24)
  const agent={session:{id:'bench'},options:{model:'bench',provider:'fixture'}}
  const services={
    userQuestions:{async ask({questions:[q]}) {
      assert.equal(q.id,'rustdesk-cua-app-access')
      return {answers:[{id:q.id,selected:[q.intent.approve]}]}
    }},
    llm:{resolveModelInfo:()=>({inputModalities:['image']}),imageRequestTarget:()=>'original'},
    attachments:{saveImages:async([{data}])=>[{width:data.readUInt32BE(16),height:data.readUInt32BE(20)}],
      readImageRequest:async ref=>ref}
  }
  const perform=createComputerUse({get:name=>services[name]})
  const scope={desktop:{machine},revision:1,exec:{agent},signal,host:'bench',check:async()=>{},
    send:action=>{
      if (action.appId) assert.equal(action.appId,appId)
      if (action.windowId) assert.ok(action.windowId.endsWith(':'+handle))
      assert.ok(!action.useSystemInput)
      return channel.request({op:'computer_use',action,project,cueOwner:'b'.repeat(32)},undefined,signal)
    }}
  let windowId
  async function call(method,args={}) {
    const start=performance.now()
    const result=await perform({...scope,action:computerAction({appId,windowId,method,...args})})
    const elapsed=performance.now()-start
    assert.equal(result.state,'ok',result.message)
    if (method==='screenshot') assert.ok(result.pixelWidth>0 && result.pixelHeight>0)
    if (method==='getAccessibilityTree') assert.ok(result.tree.length>0)
    if (method==='click') assert.ok(result.dispatched && result.inputDelivery==='window-message')
    const list=samples[method]??=[]
    list.push({ms:Number(elapsed.toFixed(2)),timings:result.timings})
    console.log(method,list.length,elapsed.toFixed(1),'ms')
    return result
  }
  const caps=await call('getCapabilities')
  assert.equal(caps.native.available,true,JSON.stringify({reason:caps.native.reason,timings:caps.timings}))
  await call('getApps')
  windowId=(await call('getWindows')).windows.find(w=>w.windowId.endsWith(':'+handle)).windowId
  await call('show')
  child.stdin.write('probe\n')
  const [left,top]=(await rows.next()).value.split(',').map(Number)
  for (let i=0;i<count;i++) await call('getAccessibilityTree',{maxElements:60})
  for (let i=0;i<count;i++) {
    const {snapshotId}=await call('screenshot')
    await call('click',{snapshotId,x:left+79,y:top+42,modifiers:['ctrl']})
  }
  child.stdin.write('gestures\n')
  assert.equal((await rows.next()).value,[count,count,0,0,0,0,0,'False'].join(','))
  if (machine.performanceProtocol===1) {
    assert.equal(samples.getCapabilities[0].timings.workerStarts,1)
    assert.ok(samples.screenshot.every(r=>r.timings.workerStarts===0))
    assert.ok(samples.click.slice(1).every(r=>r.timings.nativeReuses===1))
  }
  const summary={version:machine.helperVersion,openMs:Math.round(openMs),count}
  for(const [method,list] of Object.entries(samples)) {
    const times=list.map(x=>x.ms).sort((a,b)=>a-b)
    const median=(times[Math.floor((list.length-1)/2)]+times[Math.floor(list.length/2)])/2
    summary[method]={first:list[0].ms,median:Number(median.toFixed(2)),total:Math.round(times.reduce((a,b)=>a+b))}
  }
  const report=join(dir,'report.json')
  await writeFile(report,JSON.stringify({summary,samples},null,2))
  console.log(report,summary)
} finally {
  channel?.close()
  server?.stop()
  child.stdin.end()
}
