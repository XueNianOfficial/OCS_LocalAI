import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { Store } from '../src/store.js'
import { makeServer } from '../src/server.js'
import manifest from '../package.json' with { type:'json' }

const destination={repo:'sample-owner/questions',private:false,fork:null,enabled:true,includeAI:true}
const daily={enabled:true,intervalHours:24}

async function fixture(t,{persistent=false,prepare}={}) {
  const parent=resolve(tmpdir())
  const dir=persistent?mkdtempSync(join(parent,'ocs-welcome-')):':memory:'
  const calls={repos:[],checks:0,enabledTicks:0,closed:0}
  const remote={
    async checkRepo(repo) {
      calls.repos.push(repo)
      return {repo,private:false,fork:null,defaultBranch:'main'}
    },
    async submitBatch() { throw Error('测试不允许发送投稿') }
  }
  let server,store,base
  async function stop() {
    await server[Symbol.asyncDispose]()
    store.close()
  }
  async function start() {
    store=new Store(dir)
    prepare?.(store)
    const updates={
      status() { return store.get('test/updates') || {enabled:false,intervalHours:24} },
      configure({enabled,intervalHours}) {
        if (typeof enabled!=='boolean'||![6,24,72,168].includes(intervalHours)) throw Error('无效的更新配置')
        store.set('test/updates',{enabled,intervalHours})
        return this.status()
      },
      async tick() { if (this.status().enabled) calls.enabledTicks++ },
      async check() { calls.checks++; return {...this.status(),imported:2} },
      close() { calls.closed++ }
    }
    server=makeServer(store,remote,updates)
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    base='http://127.0.0.1:'+server.address().port+'/api/'
  }
  await start()
  t.after(async ()=>{
    await stop()
    if (persistent) {
      assert.equal(dirname(dir),parent)
      rmSync(dir,{recursive:true,maxRetries:3})
    }
  })
  async function api(path,body,expected=200,headers={'X-Local-UI':'1'}) {
    const response=await fetch(base+path,{
      method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',...headers},
      body:JSON.stringify(body)
    })
    const data=await response.json()
    assert.equal(response.status,expected,path+' '+(data.error||''))
    return data
  }
  return {api,calls,remote,restart:async()=>{ await stop(); await start() }}
}

test('首次向导可跳过，重启保留选择，之后可重新设置更新与投稿', async t=>{
  const {api,calls,restart}=await fixture(t,{persistent:true})
  const first=await api('state')
  assert.equal(first.version,manifest.version)
  assert.equal(first.onboarded,false)
  assert.equal(first.sync.enabled,false)
  assert.equal(first.updates.enabled,false)
  await api('onboarding',{skip:true})
  await restart()
  assert.equal(calls.closed,1)
  const skipped=await api('state')
  assert.equal(skipped.onboarded,true)
  assert.deepEqual(skipped.sync,first.sync)
  assert.deepEqual(skipped.updates,first.updates)
  assert.deepEqual(calls.repos,[])
  assert.equal(calls.enabledTicks,0)
  await api('onboarding',{updates:daily,sync:destination})
  assert.equal(calls.enabledTicks,1)
  await restart()
  assert.equal(calls.enabledTicks,2)
  const configured=await api('state')
  assert.equal(configured.onboarded,true)
  assert.deepEqual(configured.sync,destination)
  assert.deepEqual(configured.updates,daily)
  assert.deepEqual(calls.repos,[destination.repo])
  assert.deepEqual((await api('submissions')).counts,{})
})

test('已有模型、投稿和队列在跳过向导或只设置更新时均保留，不重新访问 GitHub', async t=>{
  const {api,calls}=await fixture(t,{prepare(store){
    store.save('model',{type:'lmstudio',model:'existing-model'})
    store.set('sync',destination)
    store.upsert({type:'short',title:'手动维护的待投稿题目',answers:['待核对']})
  }})
  for (const payload of [{skip:true},{updates:daily}]) {
    await api('onboarding',payload)
    const state=await api('state')
    assert.deepEqual(state.sync,destination)
    assert.equal(state.model.profiles.find(p=>p.id===state.model.active).model,'existing-model')
    assert.deepEqual((await api('submissions')).counts,{pending:1})
  }
  assert.deepEqual(calls.repos,[])
})

test('授权失败或仓库可见性变化不能开启投稿或使向导误报完成', async t=>{
  const {api,remote}=await fixture(t)
  await api('onboarding',{updates:daily,sync:{...destination,private:true}},400)
  remote.checkRepo=async()=>{throw Error('未登录 GitHub')}
  await api('onboarding',{updates:daily,sync:destination},400)
  const state=await api('state')
  assert.equal(state.sync.enabled,false)
  assert.equal(state.updates.enabled,false)
  assert.equal(state.onboarded,false)
  await api('onboarding',{updates:daily})
  assert.equal((await api('state')).updates.enabled,true)
})

test('非法更新选项不能触发投稿授权，手动检查不启用自动拉取', async t=>{
  const {api,calls}=await fixture(t)
  for (const updates of [{enabled:'false',intervalHours:24},{enabled:true,intervalHours:1}]) {
    await api('onboarding',{updates,sync:destination},400)
    await api('updates/config',updates,400)
  }
  for (const sync of [null,{...destination,enabled:'false'},{...destination,includeAI:'yes'}]) {
    await api('onboarding',{updates:daily,sync},400)
  }
  const before=await api('state')
  assert.equal(before.onboarded,false)
  assert.equal(before.sync.enabled,false)
  assert.deepEqual(calls.repos,[])
  assert.equal((await api('updates/check',{})).imported,2)
  assert.equal(calls.checks,1)
  assert.equal((await api('updates')).enabled,false)
  for (const intervalHours of [6,24,72,168]) {
    await api('updates/config',{enabled:true,intervalHours})
    assert.equal((await api('updates')).intervalHours,intervalHours)
  }
})

test('首次设置和更新接口拒绝跨站或未标记的请求', async t=>{
  const {api,calls}=await fixture(t)
  for (const headers of [{},{'X-Local-UI':'1',Origin:'https://example.org'}]) {
    await api('onboarding',{updates:daily,sync:destination},403,headers)
    await api('updates',undefined,403,headers)
    await api('updates/check',{},403,headers)
    await api('updates/config',daily,403,headers)
  }
  assert.equal((await api('state')).onboarded,false)
  assert.equal(calls.checks,0)
  assert.deepEqual(calls.repos,[])
})
