import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import * as deploy from '../deploy.mjs'
import { createWorkspace } from '../workspace.mjs'
import { registry } from './registry.mjs'

const signal = new AbortController().signal
const home = () => mkdtemp(join(resolve(process.env.VM_TEST_DIR || tmpdir()),'lab-setup-'))
const profile = { name:'lab', port:22011, user:'tester', rustdeskId:'123456789',
  identityFile:resolve('key'),exchangeDir:resolve('.') }
const machine = {state:'ready',os:'Windows',hostname:'WIN',arch:'x64',root:'C:\\Users\\tester\\DshVM\\work\\demo'}
const runner = {path:'%USERPROFILE%\\DshVM\\runtime'}

test('manual helper kit includes its dependencies, with no cross-account staging entry',async()=>{
  const manifest=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8'))
  assert.equal(manifest.files.includes('desktop-stage.ps1'),false)
  assert.equal('prepareDesktop' in deploy,false)
  const installer=await readFile(new URL('../desktop-setup.ps1',import.meta.url),'utf8')
  for (const file of ['sandbox.mjs','desktop-helper.mjs','desktop-channel.mjs','runner.mjs','wire.mjs']) {
    assert.ok(manifest.files.includes(file))
    assert.ok(installer.includes("'"+file+"'"))
  }
})

test('a connection only opens the SSH runner, including with legacy host preferences',async t=>{
  const sessions=new Map([['a',{id:'a',header:{}}]])
  const calls=[]
  const vm=createWorkspace(await home(),{sessions,workspaceRegistry:registry(['a']),
    policyOf:()=>({policy:'never',preset:'danger-full-access',sandbox:'danger-full-access'}),
    async send(t,meta) {
      calls.push(meta.op)
      return {meta:machine,runner}
    },
    async prepareDesktop() { calls.push('staging') }
  })
  t.after(()=>vm.dispose())
  const ui=(action,args={})=>vm.ui({sessionId:'a',action,expectedWorkspaceId:'workspace-0',...args},signal)
  for (const desktopSetup of [undefined,true,false]) {
    await ui('save',{host:{...profile,desktopSetup}})
    const {active}=await ui('connect',{name:'lab',project:'demo'})
    assert.equal(active.mode,'lite')
    assert.equal(active.helperSetup,undefined)
    assert.equal(active.access.granted,false)
    await assert.rejects(ui('prepareDesktop',{revision:active.access.revision}),/未知操作/)
    await ui('disconnect')
  }
  assert.deepEqual(calls,['open','open','open'])
})
