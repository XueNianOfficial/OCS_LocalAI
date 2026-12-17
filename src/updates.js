import { createHash } from 'node:crypto'
import { applyCommunity, entryLimit, entryName, parseCommunity } from './community.js'
import { projectRepo as repo } from './submissions.js'

const sha = value=>typeof value==='string' && /^[0-9a-f]{40}$/.test(value)
const api = 'https://api.github.com/repos/'+repo
const hour = 3600000
const defaults = {enabled:false,intervalHours:24}
const empty = {lastCheck:null,lastSuccess:null,imported:0,skipped:0,invalid:0,total:0,error:'',revision:''}
class UpdateError extends Error {}

async function download(fetchImpl,url,max,signal) {
  signal.throwIfAborted()
  const res=await fetchImpl(url,{
    redirect:'manual',credentials:'omit',signal:AbortSignal.any([signal,AbortSignal.timeout(15000)]),
    headers:{'User-Agent':'OCS-LocalAI','Accept':url.startsWith(api)?'application/vnd.github+json':'application/octet-stream'}
  })
  if (res.status!==200 || Number(res.headers.get('content-length'))>max) {
    await res.body?.cancel()
    if (res.status===403 || res.status===429) throw new UpdateError('GitHub 访问受限，请一小时后再试')
    if (res.status>=300 && res.status<400) throw new UpdateError('题库地址发生重定向，已停止下载')
    if (res.status!==200) throw new UpdateError('GitHub 题库请求失败（HTTP '+res.status+'）')
    throw new UpdateError('题库响应过大，已停止下载')
  }
  const chunks=[]
  let size=0
  for await (const chunk of res.body) {
    signal.throwIfAborted()
    size+=chunk.length
    if (size>max) throw new UpdateError('题库响应过大，已停止下载')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

async function snapshot(fetchImpl,signal) {
  async function json(path,max) {
    const bytes=await download(fetchImpl,api+path,max,signal)
    try { return JSON.parse(bytes.toString('utf8')) }
    catch { throw new UpdateError('无法读取 GitHub 题库索引') }
  }
  async function tree(hash) {
    if (!sha(hash)) throw new UpdateError('GitHub 题库索引版本无效')
    const data=await json('/git/trees/'+hash,4*1024*1024)
    if (data?.sha!==hash || data.truncated!==false || !Array.isArray(data.tree)) throw new UpdateError('GitHub 题库索引不完整')
    return data.tree
  }
  // Pin both the file list and every raw download to one main commit.
  const branch=await json('/branches/main',256*1024)
  const revision=branch?.commit?.sha
  if (branch?.name!=='main' || !sha(revision)) throw new UpdateError('无法确认题库主分支')
  const root=await tree(branch.commit.commit?.tree?.sha)
  const dir=root.find(row=>row?.path==='question-bank')
  if (!dir) return {revision,files:[]}
  if (dir.type!=='tree' || dir.mode!=='040000') throw new UpdateError('题库目录不是普通目录')
  return {revision,files:await tree(dir.sha)}
}

async function collect(store,fetchImpl,signal) {
  const {revision,files}=await snapshot(fetchImpl,signal)
  if (files.length>10000) throw new UpdateError('社区题库索引超过 10000 项')
  const counts={imported:0,skipped:0,invalid:0,total:files.length,revision}
  const names=new Set(), changed=[]
  let bytes=0
  for (const row of files) {
    const name=row?.path
    if (typeof name!=='string' || !entryName.test(name) || row.type!=='blob' || row.mode!=='100644' ||
        !sha(row.sha) || !Number.isSafeInteger(row.size) || row.size<1 || row.size>entryLimit) {
      counts.invalid++
      continue
    }
    if (names.has(name)) throw new UpdateError('GitHub 题库索引包含重复项')
    names.add(name)
    if (store.get('community-blob/'+name)===row.sha) {counts.skipped++;continue}
    bytes+=row.size
    changed.push(row)
  }
  if (changed.length>2000 || bytes>8*1024*1024) throw new UpdateError('单次更新超过 2000 道题或 8 MiB，请先更新本地程序')
  const pending=[]
  let next=0
  async function worker() {
    while (next<changed.length) {
      const {path:name,size,sha:blob}=changed[next++]
      const url='https://raw.githubusercontent.com/'+repo+'/'+revision+'/question-bank/'+name
      const body=await download(fetchImpl,url,size,signal)
      const actual=createHash('sha1').update('blob '+body.length+'\0').update(body).digest('hex')
      if (body.length!==size || actual!==blob) throw new UpdateError('题库文件校验失败，请稍后重试')
      try { pending.push({name,blob,file:parseCommunity(body,name)}) }
      catch { counts.invalid++ }
    }
  }
  await Promise.all(Array.from({length:Math.min(4,changed.length)},worker))
  return {counts,pending}
}

export class CommunityUpdates {
  constructor(store,{fetchImpl=globalThis.fetch}={}) {
    this.store=store
    this.fetchImpl=fetchImpl
    this.job=null
    this.closed=false
  }
  status() {
    return {...defaults,...this.store.get('updateConfig'),...empty,...this.store.get('updateResult'),repo,running:!!this.job}
  }
  configure({enabled,intervalHours=24}) {
    if (typeof enabled!=='boolean' || ![6,24,72,168].includes(intervalHours)) throw Error('更新频率应为 6、24、72 或 168 小时')
    const previous=this.status()
    this.store.set('updateConfig',{enabled,intervalHours})
    if (!previous.enabled && enabled) this.store.set('updateDue',0)
    else if (previous.intervalHours!==intervalHours && !previous.error) {
      this.store.set('updateDue',previous.lastSuccess ? previous.lastSuccess+intervalHours*hour : 0)
    }
    if (!enabled && this.job?.auto) this.job.controller.abort()
    return this.status()
  }
  async tick() {
    if (this.closed || !this.status().enabled || Date.now()<(this.store.get('updateDue')||0)) return
    return this.check(true)
  }
  async check(auto=false) {
    if (this.closed) throw Error('更新服务已关闭')
    if (this.job) return this.job.promise
    const controller=new AbortController()
    const job=this.job={controller,auto}
    job.promise=this.run(controller).finally(()=>{this.job=null}).then(()=>this.status())
    return job.promise
  }
  async run(controller) {
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(90000)])
    try {
      const {counts,pending}=await collect(this.store,this.fetchImpl,signal)
      signal.throwIfAborted()
      // Recheck local ownership after downloads. No network calls or partial
      // updates occur while the SQLite transaction holds its write lock.
      this.store.transaction(()=>{
        for (const {name,blob,file} of pending) {
          if (applyCommunity(this.store,name,file,blob)) counts.imported++
          else counts.skipped++
        }
        const now=Date.now()
        this.store.set('updateResult',{...counts,lastCheck:now,lastSuccess:now,error:''})
        this.store.set('updateDue',now+this.status().intervalHours*hour)
      })
    } catch(err) {
      if (controller.signal.aborted) throw Error('更新已取消')
      controller.abort() // stop sibling downloads on failure
      const timedOut=err.name==='TimeoutError'
      const message=err instanceof UpdateError ? err.message :
        timedOut?'题库更新超时，请稍后重试':'暂时无法更新题库，请检查网络或本地数据库'
      const now=Date.now()
      this.store.set('updateResult',{...this.store.get('updateResult'),lastCheck:now,error:message})
      this.store.set('updateDue',now+hour)
      throw Error(message)
    }
  }
  close() {
    this.closed=true
    this.job?.controller.abort()
  }
}
