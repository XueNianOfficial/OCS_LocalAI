import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { entryKey, serializeEntry } from '../src/bank-review.js'
import { makeServer } from '../src/server.js'
import { Store } from '../src/store.js'
import { Submissions } from '../src/submissions.js'

const target = {repo:'some-owner/study',private:true,fork:null,enabled:true,includeAI:false}
const manual = {title:'地球的天然卫星是什么？',type:'single',options:['木星','月球'],answers:['月球'],explanation:'月球绕地球公转。'}
const ai = {title:'太阳是恒星吗？',type:'judgement',options:[]}
const generated = {answers:['正确'],explanation:'太阳属于恒星。',model:'secret-model',provider:'local',
  sources:[{title:'隐私信息',url:'https://example.com/secret'}]}

function fixture(t) {
  const db = new Store(':memory:')
  const calls = []
  const remote = {
    async checkRepo(repo) { return {repo,private:true,fork:null,defaultBranch:'main'} },
    async submitBatch(repo,files,options) {
      calls.push({repo,files,options})
      return {number:42}
    }
  }
  const sync = new Submissions(db,remote)
  t.after(()=>db.close())
  return {db,remote,sync,calls}
}

test('默认关闭，仅提交授权后新增或更正的人工题目，同题多次编辑只保留最新版', async t=>{
  const {db,sync,calls} = fixture(t)
  const id = db.upsert(manual)
  assert.equal(sync.config.enabled,false)
  await sync.flush(true)
  await sync.configure(target)
  db.cache(ai,generated)
  db.upsert({...manual,title:'批量导入的题目'},undefined,{imported:true})
  db.write({...manual,title:'已审核的题目',origin:'community'})
  assert.deepEqual(sync.status().counts,{})
  db.upsert(manual,id)
  const revised = {...manual,explanation:'更正后的解析'}
  db.upsert(revised,id)
  assert.deepEqual(sync.status().counts,{pending:1})
  await sync.flush()
  assert.equal(calls.length,0)
  const last = await sync.flush(true)
  assert.equal(last.number,42)
  assert.equal(calls.length,1)
  assert.equal(calls[0].repo,target.repo)
  assert.deepEqual(calls[0].files,[{path:'question-bank/'+entryKey(revised)+'.json',content:serializeEntry(revised)}])
  assert.equal(calls[0].options.expectedPrivate,true)
  assert.equal(calls[0].options.expectedFork,null)
  assert.deepEqual(sync.status().counts,{})
})

test('自动调度尊重缓冲期与批量上限，AI 题只上传五个题目字段', async t=>{
  const {db,sync,calls} = fixture(t)
  let now = Date.now()
  t.mock.method(Date,'now',()=>now)
  await sync.configure({...target,includeAI:true})
  db.cache(ai,generated)
  for (let i=0; i<20; i++) db.upsert({...manual,title:manual.title+i})
  now+=59_000
  await sync.flush()
  assert.equal(calls.length,0)
  now+=2_000
  await sync.flush()
  assert.equal(calls[0].files.length,20)
  assert.deepEqual(JSON.parse(calls[0].files[0].content),{...ai,answers:generated.answers,explanation:generated.explanation})
  assert.deepEqual(sync.status().counts,{pending:1})
  await sync.flush()
  assert.equal(calls.length,1)
  now+=301_000
  await sync.flush()
  assert.equal(calls[1].files.length,1)
  assert.deepEqual(sync.status().counts,{})
})

test('导入覆盖、删除以及事务回滚不会留下待上传的内容', async t=>{
  const {db,sync,calls} = fixture(t)
  await sync.configure(target)
  db.upsert(manual)
  db.upsert({...manual,explanation:'私有解析'},undefined,{imported:true})
  const id = db.upsert({...manual,title:'即将删除'})
  db.delete('bank',id)
  assert.throws(()=>db.transaction(()=>{
    db.upsert({...manual,title:'回滚题目'})
    throw Error('回滚')
  }),/回滚/)
  assert.deepEqual(sync.status().counts,{})
  await sync.flush(true)
  assert.equal(calls.length,0)
})

test('疑似隐私内容保留在本地，强制提交也不可绕过检查，修订后可正常提交', async t=>{
  const {db,sync,calls} = fixture(t)
  await sync.configure(target)
  const id = db.upsert({...manual,explanation:'请联系 student@example.org'})
  const {rows,counts} = sync.status()
  assert.deepEqual(counts,{blocked:1})
  assert.ok(rows[0].reason)
  assert.doesNotMatch(JSON.stringify(rows),/student@example/)
  assert.match(db.match(manual).explanation,/student@example/)
  await sync.flush(true)
  assert.equal(calls.length,0)
  db.upsert(manual,id)
  await sync.flush(true)
  assert.equal(calls.length,1)
  assert.doesNotMatch(JSON.stringify(calls),/student@example/)
})

test('发送前重新检查当前凭据，入队之后才保存的密钥也不会上传', async t=>{
  const {db,sync,calls} = fixture(t)
  await sync.configure(target)
  db.upsert({...manual,explanation:'例子 '+db.get('token')})
  const key = 'my-local-test-key'
  db.upsert({...manual,title:'带示例的题干',explanation:'例子 '+key})
  assert.deepEqual(sync.status().counts,{blocked:1,pending:1})
  db.save('model',{type:'custom',model:'test',apiKey:key})
  await sync.flush(true)
  assert.deepEqual(sync.status().counts,{blocked:2})
  assert.equal(calls.length,0)
})

test('收窄授权移除 AI 待提交项，仓库变更或关闭时清理队列，仓库信息不一致时拒绝启用', async t=>{
  const {db,sync,calls} = fixture(t)
  await assert.rejects(sync.configure({...target,private:false}))
  await assert.rejects(sync.configure({...target,fork:'contributor/study'}))
  assert.equal(sync.config.enabled,false)
  await sync.configure({...target,includeAI:true})
  db.cache(ai,generated)
  db.upsert(manual)
  assert.deepEqual(sync.status().counts,{pending:2})
  await sync.configure(target)
  assert.deepEqual(sync.status().rows.map(r=>r.origin),['manual'])
  await sync.configure({...target,repo:'some-owner/other'})
  assert.deepEqual(sync.status().counts,{})
  db.upsert({...manual,title:'新仓库的新题目'})
  await sync.configure({enabled:false})
  await sync.configure(target)
  assert.deepEqual(sync.status().counts,{})
  await sync.flush(true)
  assert.equal(calls.length,0)
})

test('发送中的并发请求共用一次提交，已删除题目不复活、已编辑题目不会被旧结果清除', async t=>{
  const {db,sync,remote} = fixture(t)
  await sync.configure(target)
  const id = db.upsert(manual)
  const removed = db.upsert({...manual,title:'准备删除'})
  const {promise,resolve} = Promise.withResolvers()
  const send = t.mock.method(remote,'submitBatch',()=>promise)
  const first = sync.flush(true)
  const again = sync.flush(true)
  assert.equal(sync.status().running,true)
  assert.throws(()=>sync.cancel(sync.status().rows[0].id))
  await assert.rejects(sync.configure({enabled:false}))
  db.upsert({...manual,explanation:'下一轮再提交'},id)
  db.delete('bank',removed)
  resolve({number:43})
  await Promise.all([first,again])
  assert.equal(send.mock.callCount(),1)
  assert.deepEqual(sync.status().rows.map(row=>row.title),[manual.title])
  assert.equal(sync.status().running,false)
})

test('网络故障后按原批次重试，不混入后来入队的新题，重复内容返回 unchanged', async t=>{
  const {db,sync,remote} = fixture(t)
  await sync.configure(target)
  db.upsert(manual)
  const batches = []
  remote.submitBatch = async (_repo,files)=>{
    batches.push(files)
    if (batches.length===1) throw Error('网络中断')
    return {unchanged:true}
  }
  await assert.rejects(sync.flush(true),/网络中断/)
  const [row] = sync.status().rows
  assert.equal(row.attempts,1)
  assert.match(row.reason,/网络中断/)
  assert.equal(row.status,'pending')
  await sync.flush()
  assert.equal(batches.length,1)
  db.upsert({...manual,title:'随后新增的题目'})
  const result = await sync.flush(true)
  assert.equal(result.unchanged,true)
  assert.deepEqual(batches[1],batches[0])
  assert.deepEqual(sync.status().rows.map(row=>row.title),['随后新增的题目'])
})

test('连续五次失败后暂停自动重试，手动重试成功后出队', async t=>{
  const {db,sync,remote} = fixture(t)
  let now = Date.now()
  t.mock.method(Date,'now',()=>now)
  await sync.configure(target)
  db.upsert(manual)
  const send = t.mock.method(remote,'submitBatch',async()=>{throw new DOMException('超时','TimeoutError')})
  for (let attempt=1;attempt<=5;attempt++) {
    now+=301_000
    await assert.rejects(sync.flush(),/超时/)
    assert.equal(sync.status().rows[0].attempts,attempt)
  }
  assert.deepEqual(sync.status().counts,{failed:1})
  now+=301_000
  await sync.flush()
  assert.equal(send.mock.callCount(),5)
  send.mock.restore()
  assert.equal((await sync.flush(true)).number,42)
  assert.deepEqual(sync.status().counts,{})
})

test('本机控制台可检查、配置、查看、取消和发送，未授权请求无法操作队列', async t=>{
  const {db,remote,calls} = fixture(t)
  const server = makeServer(db,remote)
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server[Symbol.asyncDispose]())
  const endpoint = 'http://127.0.0.1:'+server.address().port+'/api/'
  async function api(path,body,method=body?'POST':'GET') {
    const res = await fetch(endpoint+path,{method,headers:{'X-Local-UI':'1','Content-Type':'application/json'},body:JSON.stringify(body)})
    assert.equal(res.status,200,path)
    return res.json()
  }
  assert.equal((await fetch(endpoint+'submissions')).status,403)
  assert.equal((await api('submissions/check',{repo:target.repo})).repo,target.repo)
  await api('submissions/config',target)
  assert.equal((await api('state')).sync.enabled,true)
  const {id} = await api('bank',manual)
  const [job] = (await api('submissions')).rows
  assert.deepEqual(await api('submissions/'+job.id,undefined,'DELETE'),{deleted:1})
  assert.equal(db.match(manual).id,id)
  await api('bank/import',{items:[{...manual,title:'导入题目'}]})
  assert.deepEqual((await api('submissions')).counts,{})
  await api('bank',{...manual,id,explanation:'人工修订'})
  const {result} = await api('submissions/flush',{})
  assert.equal(result.number,42)
  assert.deepEqual((await api('submissions')).last,result)
  assert.equal(calls.length,1)
})

test('旧的仓库连接检查不能覆盖之后的停用操作', async t=>{
  const {sync,remote}=fixture(t)
  const {promise,resolve}=Promise.withResolvers()
  remote.checkRepo=()=>promise
  const late=sync.configure(target)
  await sync.configure({enabled:false})
  resolve(target)
  await assert.rejects(late,/更改/)
  assert.equal(sync.config.enabled,false)
})
