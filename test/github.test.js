import test from 'node:test'
import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { checkRepo, submitBatch } from '../src/github.js'
import { entryKey, serializeEntry } from '../src/bank-review.js'
import { examples } from '../src/questions.js'

const repo = 'octo/bank'
const target = '/repos/'+repo
const main = 'a'.repeat(40), baseTree = 'b'.repeat(40), nextTree = 'c'.repeat(40), created = 'd'.repeat(40)
const entries = examples.map(q=>({path:'question-bank/'+entryKey(q)+'.json',content:serializeEntry(q)}))
const expectedPR = {number:42,url:'https://github.com/octo/bank/pull/42'}
const writable = {full_name:repo,private:false,default_branch:'main',permissions:{push:true}}

// Replace the subprocess boundary itself. No test can launch gh with local credentials.
function fixture(t,override=()=>undefined) {
  const calls = []
  t.mock.method(childProcess,'execFile',(file,args,options,done)=>{
    assert.equal(file,'gh')
    assert.equal(options.shell,false)
    assert.equal(options.windowsHide,true)
    assert.equal(options.env.GH_PROMPT_DISABLED,'1')
    assert.deepEqual(args.slice(0,4),['api','--hostname','github.com','--method'])
    const [, , , ,method,endpoint] = args
    return {stdin:{on(){},end(input) {
      const body = input && JSON.parse(input)
      assert.deepEqual(args.slice(6),body ? ['--input','-'] : [])
      assert.equal(method,body ? 'POST':'GET')
      calls.push({method,endpoint,body})
      const response = override(endpoint,body) ?? (
        endpoint===target ? writable :
        endpoint===target+'/git/ref/heads/main' ? {object:{sha:main}} :
        endpoint===target+'/git/commits/'+main ? {tree:{sha:baseTree}} :
        endpoint.endsWith('/git/trees') ? {sha:nextTree} :
        endpoint.startsWith(target+'/pulls?') ? [] :
        endpoint.endsWith('/git/commits') ? {sha:created} :
        endpoint.endsWith('/git/refs') ? {} :
        endpoint===target+'/pulls' ? {number:42} : null)
      assert.notEqual(response,null,'Unexpected request: '+endpoint)
      if (typeof response==='number') return done(Error('sensitive'),'', 'sensitive (HTTP '+response+')')
      if (response instanceof Error) return done(response,'','sensitive')
      done(null,JSON.stringify(response),'')
    }}}
  })
  return calls
}

test('批量题目只发布一个独立分支、单次 commit 和一个 PR，重排文件不改变批次',async t=>{
  const calls = fixture(t)
  assert.deepEqual(await checkRepo(repo),{repo,private:false,defaultBranch:'main',fork:null})
  assert.deepEqual(await submitBatch(repo,entries),expectedPR)
  const writes = calls.filter(c=>c.body)
  assert.deepEqual(writes.map(c=>c.endpoint),['/git/trees','/git/commits','/git/refs','/pulls'].map(path=>target+path))
  assert.equal(writes[0].body.base_tree,baseTree)
  assert.deepEqual(writes[0].body.tree,entries.map(entry=>({...entry,mode:'100644',type:'blob'})).sort((a,b)=>a.path.localeCompare(b.path)))
  assert.deepEqual(writes[1].body.parents,[main])
  assert.equal(writes[1].body.tree,nextTree)
  assert.equal(writes[2].body.sha,created)
  assert.match(writes[2].body.ref,/^refs\/heads\/question-bank\/[a-f0-9]{64}$/)
  assert.equal(writes[3].body.base,'main')
  assert.equal('refs/heads/'+writes[3].body.head,writes[2].body.ref)
  await submitBatch(repo,entries.toReversed())
  assert.equal(calls.at(-1).body.head,writes[3].body.head)
})

test('提交前拒绝危险仓库名、非规范题目、错路径、重复和过大的批次',async t=>{
  const calls = fixture(t)
  for (const input of ['x','octo/..','a/b/c','x/y?a','@user/a','a/b.git','a/b;pwd']) {
    await assert.rejects(checkRepo(input),/owner\/repo/)
  }
  for (const files of [[],Array(21).fill(entries[0]),entries.concat(entries[0]),
    [{...entries[0],path:'../README.md'}],[{...entries[0],content:entries[0].content+' '}],
    [{...entries[0],content:JSON.stringify({...examples[0],apiKey:'secret'})}]]) {
    await assert.rejects(submitBatch(repo,files))
  }
  assert.equal(calls.length,0)
})

test('只向已确认的直属 Fork 写入，PR 指向原仓库，并复查可见性和权限',async t=>{
  const fork = 'alice/bank'
  const parent = {full_name:repo}
  const calls = fixture(t,path=>{
    if (path===target) return {...writable,permissions:{push:false}}
    if (path==='/user') return {login:'alice'}
    if (path==='/repos/'+fork) return {...writable,full_name:fork,default_branch:'develop',fork:true,parent}
  })
  assert.deepEqual(await checkRepo(repo),{repo,private:false,defaultBranch:'main',fork})
  await assert.rejects(submitBatch(repo,entries,{expectedPrivate:true}),/可见性/)
  await assert.rejects(submitBatch(repo,entries,{expectedFork:null}),/目标/)
  parent.full_name = 'wrong/bank'
  await assert.rejects(submitBatch(repo,entries),/直属 Fork/)
  assert.ok(calls.every(c=>!c.body))
  parent.full_name = repo
  assert.deepEqual(await submitBatch(repo,entries,{expectedPrivate:false,expectedFork:fork}),expectedPR)
  const writes = calls.filter(c=>c.body)
  assert.ok(writes.slice(0,-1).every(c=>c.endpoint.startsWith('/repos/alice/bank/git/')))
  assert.equal(writes.at(-1).endpoint,target+'/pulls')
  assert.match(writes.at(-1).body.head,/^alice:question-bank\//)
  assert.equal(writes.at(-1).body.base,'main')
})

test('没有推送权限且没有 Fork 时提供手动 Fork 引导，不代用户建仓',async t=>{
  const calls = fixture(t,path=>path===target ? {...writable,permissions:{}} : path==='/user' ? {login:'alice'} : 404)
  await assert.rejects(submitBatch(repo,entries),/先在 GitHub 页面.*Fork/)
  assert.ok(calls.every(c=>!c.body))
})

test('主分支无变化、同批次已有 PR 或已关闭时不创建分支与 PR',async t=>{
  let state
  const calls = fixture(t,path=>{
    if (!state && path.endsWith('/git/trees')) return {sha:baseTree}
    if (path.startsWith(target+'/pulls?')) return [{number:42,state}]
  })
  assert.deepEqual(await submitBatch(repo,entries),{unchanged:true})
  for (state of ['open','closed']) assert.deepEqual(await submitBatch(repo,entries),expectedPR)
  assert.ok(calls.every(c=>!c.body || c.endpoint.endsWith('/git/trees')))
})

test('分支已发布但 PR 请求中断时，重试校验提交树，避免覆盖他人内容',async t=>{
  let tree = 'f'.repeat(40)
  const calls = fixture(t,path=>{
    if (path.endsWith('/git/refs')) return 422
    if (path.startsWith(target+'/git/ref/heads/question-bank/')) return {object:{sha:created}}
    if (path===target+'/git/commits/'+created) return {tree:{sha:tree},parents:[{sha:main}]}
  })
  await assert.rejects(submitBatch(repo,entries),/已被修改/)
  assert.equal(calls.filter(c=>c.endpoint===target+'/pulls').length,0)
  tree = nextTree
  assert.deepEqual(await submitBatch(repo,entries),expectedPR)
})

test('重试期间默认分支前进且并发任务刚创建 PR 时仍能识别原提交', async t=>{
  const parent = 'e'.repeat(40)
  let exists = false
  fixture(t,path=>{
    if (path.endsWith('/git/refs')) return 422
    if (path.startsWith(target+'/git/ref/heads/question-bank/')) return {object:{sha:created}}
    if (path===target+'/git/commits/'+created) return {tree:{sha:nextTree},parents:[{sha:parent}]}
    if (path===target+'/compare/'+parent+'...'+main+'?per_page=1') return {status:'ahead'}
    if (path===target+'/git/commits/'+parent) return {tree:{sha:baseTree}}
    if (path===target+'/pulls') { exists=true;return 422 }
    if (path.startsWith(target+'/pulls?') && exists) return [{number:42}]
  })
  assert.deepEqual(await submitBatch(repo,entries),expectedPR)
  assert.equal(exists,true)
})

test('权限、CLI 缺失和取消错误均不透传 gh 输出',async t=>{
  let failure = Object.assign(Error('sensitive'),{code:'ENOENT'})
  fixture(t,()=>failure)
  await assert.rejects(checkRepo(repo),/请安装 GitHub CLI/)
  failure = 403
  await assert.rejects(checkRepo(repo),err=>/权限/.test(err.message)&&!err.message.includes('sensitive'))
  await assert.rejects(checkRepo(repo,{signal:AbortSignal.abort()}),/取消/)
})
