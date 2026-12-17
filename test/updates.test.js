import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { serializeEntry, entryKey } from '../src/bank-review.js'
import { Store } from '../src/store.js'
import { CommunityUpdates } from '../src/updates.js'
import { examples } from '../src/questions.js'
import { applyCommunity, parseCommunity } from '../src/community.js'

const repo='XueNianOfficial/OCS_LocalAI'
const api='https://api.github.com/repos/'+repo
const revision='a'.repeat(40), root='b'.repeat(40), dir='c'.repeat(40)
const raw='https://raw.githubusercontent.com/'+repo+'/'+revision+'/question-bank/'
const item={title:'太阳系中最大的行星是？',type:'single',options:['木星','水星'],answers:['木星'],explanation:'木星的体积最大。'}
function file(entry,content=serializeEntry(entry)) {
  const bytes=Buffer.from(content)
  const path=entryKey(entry)+'.json'
  const sha=createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex')
  return {bytes,meta:{path,sha,size:bytes.length,type:'blob',mode:'100644'}}
}
const f=file(item)

function setup(t) {
  const db=new Store(':memory:')
  const calls=[]
  const mock={files:[f],tree:{},handler:null}
  async function fetchImpl(url,options) {
    calls.push({url,options})
    const substitute=await mock.handler?.(url,options)
    if (substitute) return substitute
    if (url===api+'/branches/main') return Response.json({name:'main',commit:{sha:revision,commit:{tree:{sha:root}}}})
    if (url===api+'/git/trees/'+root) return Response.json({sha:root,truncated:false,tree:mock.files ? [
      {path:'question-bank',mode:'040000',type:'tree',sha:dir} ] : []})
    if (url===api+'/git/trees/'+dir) return Response.json({sha:dir,truncated:false,tree:mock.files.map(row=>row.meta),...mock.tree})
    const row=mock.files.find(file=>raw+file.meta.path===url)
    if (!row) throw Error('Unexpected URL')
    return new Response(row.bytes)
  }
  const updater=new CommunityUpdates(db,{fetchImpl})
  t.after(()=>{updater.close();db.close()})
  return {db,updater,mock,calls,fetchImpl}
}

test('默认不联网，自动检查遵守时间间隔，启用后立即检查，无题库目录时计数为零',async t=>{
  const {db,updater,calls,mock,fetchImpl}=setup(t)
  let now=1_000_000
  t.mock.method(Date,'now',()=>now)
  mock.files=null
  assert.deepEqual(updater.status(),{enabled:false,intervalHours:24,repo,running:false,lastCheck:null,lastSuccess:null,
    imported:0,skipped:0,invalid:0,total:0,error:'',revision:''})
  await updater.tick()
  assert.equal(calls.length,0)
  assert.throws(()=>updater.configure({enabled:1}))
  assert.throws(()=>updater.configure({enabled:true,intervalHours:8}))
  updater.configure({enabled:true,intervalHours:6})
  const first=await updater.tick()
  assert.equal(first.total,0)
  assert.equal(first.lastSuccess,now)
  assert.equal(first.revision,revision)
  assert.equal(first.running,false)
  assert.equal(calls.length,2)
  const second=new CommunityUpdates(db,{fetchImpl})
  now+=6*3600000-1
  await second.tick()
  assert.equal(calls.length,2)
  now+=2
  await second.tick()
  assert.equal(calls.length,4)
  second.configure({enabled:false})
  now+=2*86400000
  await second.tick()
  assert.equal(calls.length,4)
  second.configure({enabled:true,intervalHours:168})
  await second.tick()
  assert.equal(calls.length,6)
})

test('手动检查固定 main 提交，拒绝重定向和传密钥，同版增量更新不复活本地删除的题目',async t=>{
  const {db,updater,mock,calls}=setup(t)
  db.set('sync',{repo:'elsewhere/project',enabled:true,includeAI:true})
  db.save('model',{type:'custom',model:'test',apiKey:'token-for-mock'})
  const status=await updater.check()
  assert.equal(status.imported,1)
  assert.equal(db.match(item).origin,'community')
  assert.equal(calls[3].url,raw+f.meta.path)
  for (const {url,options} of calls) {
    assert.equal(options.redirect,'manual')
    assert.equal(options.credentials,'omit')
    assert.ok(!options.body)
    assert.ok(!JSON.stringify({url,options}).includes('token-for-mock'))
  }
  assert.equal(db.db.prepare('SELECT count(*) AS n FROM submissions').get().n,0)
  db.delete('bank',db.match(item).id)
  assert.equal((await updater.check()).skipped,1)
  assert.equal(calls.filter(c=>c.url.startsWith(raw)).length,1)
  assert.equal(db.match(item),undefined)
  mock.files=[file({...item,explanation:'修订版'})]
  assert.equal((await updater.check()).imported,1)
  assert.equal(db.match(item).explanation,'修订版')
  const bundled=parseCommunity(f.bytes,f.meta.path)
  assert.equal(db.transaction(()=>applyCommunity(db,f.meta.path,bundled)),false)
  assert.equal(db.match(item).explanation,'修订版')
})

test('下载中发生人工编辑、示例冲突和待投稿时保留本地答案，不清空队列',async t=>{
  const {db,updater,mock}=setup(t)
  const other={...item,title:'另一个问题'}
  db.set('sync',{enabled:true,includeAI:true})
  db.cache(other,{answers:['水星']})
  mock.files=[f,file(other),file({...examples[0],answers:['栈']})]
  mock.handler=url=>{
    if (url===raw+f.meta.path) db.upsert({...item,answers:['水星']})
  }
  const status=await updater.check()
  assert.equal(status.skipped,3)
  assert.equal(db.match(other).origin,'ai')
  assert.equal(db.match(item).origin,'manual')
  assert.equal(db.match(examples[0]).origin,'example')
  assert.equal(db.db.prepare('SELECT count(*) AS n FROM submissions').get().n,2)
  db.db.exec('DELETE FROM submissions')
  mock.handler=null
  assert.equal((await updater.check()).imported,1)
  assert.equal(db.match(other).origin,'community')
})

test('拒绝损坏的索引和超限文件，跳过危险条目，只下载普通题目 JSON',async t=>{
  const {db,updater,mock,calls}=setup(t)
  mock.tree.truncated=true
  await assert.rejects(updater.check(),/不完整/)
  mock.tree.truncated=false
  mock.files=[f,f]
  await assert.rejects(updater.check(),/重复项/)
  const invalid=file({...item,title:'非法内容'},'{"token":"hidden"}')
  mock.files=[f,invalid,...[{mode:'120000'},{type:'tree'},{size:65537},{size:0},{path:'../../evil.json'},
    {path:'other.js'},{path:'https://example.org/'},{sha:'%2f'}].map(x=>({meta:{...f.meta,...x}}))]
  const status=await updater.check()
  assert.equal(status.invalid,9)
  assert.equal(status.imported,1)
  assert.equal(db.match(item).origin,'community')
  assert.deepEqual(calls.filter(c=>c.url.startsWith(raw)).map(c=>c.url),[raw+f.meta.path,raw+invalid.meta.path])
})

test('上游失败不部分写入，重试退避一小时，手动可重试且不展示响应内容',async t=>{
  const {db,updater,mock,calls}=setup(t)
  let now=10000
  t.mock.method(Date,'now',()=>now)
  const other=file({...item,title:'另一道题'})
  updater.configure({enabled:true})
  mock.files=[f,other]
  mock.handler=url=>url===raw+other.meta.path ? new Response('private response text',{status:429}) : null
  await assert.rejects(updater.tick(),/受限/)
  assert.equal(db.match(item),undefined)
  assert.equal(updater.status().lastSuccess,null)
  assert.equal(updater.status().lastCheck,now)
  assert.doesNotMatch(updater.status().error,/private/)
  const n=calls.length
  now+=3599999
  await updater.tick()
  assert.equal(calls.length,n)
  now+=1
  mock.handler=()=>new Response('',{status:302,headers:{Location:'https://example.org'}})
  await assert.rejects(updater.tick(),/重定向/)
  mock.handler=null
  assert.equal((await updater.check()).imported,2)
  assert.equal(updater.status().error,'')
  assert.equal(updater.status().lastSuccess,now)
})

test('下载文件校验 Git blob SHA 和实际大小，拒绝篡改或超限内容',async t=>{
  const {db,updater,mock}=setup(t)
  mock.handler=url=>url.startsWith(raw) ? new Response(Buffer.alloc(f.meta.size)) : null
  await assert.rejects(updater.check(),/校验失败/)
  mock.handler=url=>url.startsWith(raw) ? new Response(Buffer.alloc(f.meta.size+1)) : null
  await assert.rejects(updater.check(),/过大/)
  assert.equal(db.match(item),undefined)
})

test('重复检查复用请求，关闭自动检查或服务时停止下载',async t=>{
  const {updater,mock,calls}=setup(t)
  mock.handler=(_url,{signal})=>new Promise((_,reject)=>{
    signal.addEventListener('abort',()=>reject(signal.reason),{once:true})
  })
  updater.configure({enabled:true})
  const auto=updater.tick()
  assert.equal(updater.status().running,true)
  updater.configure({enabled:false})
  await assert.rejects(auto,/取消/)
  assert.equal(updater.status().running,false)
  const jobs=[updater.check(),updater.check()]
  assert.equal(calls.length,2)
  updater.close()
  for (const p of jobs) await assert.rejects(p,/取消/)
  await assert.rejects(updater.check(),/关闭/)
})
