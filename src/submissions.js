import { entryKey, serializeEntry } from './bank-review.js'

export const projectRepo = 'XueNianOfficial/OCS_LocalAI'
export const defaultSync = {repo:projectRepo, enabled:false, includeAI:false}

// The queue only points at a bank row. No token, history, provider, model or
// search metadata is copied to the public submission.
function fileFor(store,body) {
  const {title,type,options,answers,explanation} = JSON.parse(body)
  const entry = {title,type,options,answers,explanation}
  const content = serializeEntry(entry)
  const keys=store.db.prepare("SELECT json_extract(value,'$.apiKey') AS k FROM settings WHERE key LIKE 'model/%' OR key LIKE 'search/%'").all()
  const values=[title,type,...options,...answers,explanation||'']
  if ([store.get('token'),...keys.map(row=>row.k)].some(k=>k?.length>=6 && values.some(v=>v.includes(k)))) {
    throw Error('题目包含本机保存的访问凭据')
  }
  return {path:'question-bank/'+entryKey(entry)+'.json',content}
}

export function trackChange(store, id, origin) {
  const config = store.get('sync')
  store.db.prepare('DELETE FROM submissions WHERE bank_id=?').run(id)
  if (!config?.enabled || !(origin==='manual' || (origin==='ai' && config.includeAI))) return id
  const {body} = store.db.prepare('SELECT body FROM bank WHERE id=?').get(id)
  let reason = ''
  try { fileFor(store,body) } catch (err) { reason=err.message }
  store.db.prepare('INSERT INTO submissions(bank_id,status,reason,due) VALUES(?,?,?,?)')
    .run(id,reason?'blocked':'pending',reason,Date.now()+60000)
  return id
}

export class Submissions {
  constructor(store, github) {
    this.store = store
    this.github = github
    this.running = null
    this.configRequest = 0
  }
  get config() { return this.store.get('sync') || defaultSync }
  async configure(input) {
    if (this.running) throw Error('正在提交，请等待本次提交结束后再切换')
    const request=++this.configRequest
    const old = this.config
    let next = {...old,enabled:false}
    if (input.enabled === true) {
      const {repo,private:isPrivate,fork} = await this.github.checkRepo(input.repo)
      if (repo !== input.repo || isPrivate !== input.private || fork !== input.fork) throw Error('仓库信息已变化，请重新检查并确认目标')
      next = {repo,private:isPrivate,fork,enabled:true,includeAI:input.includeAI===true}
    }
    if (this.running) throw Error('正在提交，请等待本次提交结束后再切换')
    this.store.transaction(()=>{
      if (request!==this.configRequest || JSON.stringify(old)!==JSON.stringify(this.config)) {
        throw Error('投稿设置已更改，请刷新后重试')
      }
      // No queued content can survive a change of destination or consent.
      if (!next.enabled || old.repo!==next.repo || old.fork!==next.fork || old.private!==next.private) {
        this.store.db.exec('DELETE FROM submissions')
        this.store.set('syncNext',0)
      } else if (!next.includeAI) {
        this.store.db.exec("DELETE FROM submissions WHERE bank_id IN (SELECT id FROM bank WHERE json_extract(body,'$.origin')='ai')")
      }
      this.store.set('sync',next)
    })
    return this.status()
  }
  status() {
    const {db}=this.store
    const counts=db.prepare('SELECT status,COUNT(*) n FROM submissions GROUP BY status').all()
    const rows=db.prepare(`SELECT s.id,b.title,s.status,s.reason,s.attempts,s.due,json_extract(b.body,'$.origin') origin
      FROM submissions s JOIN bank b ON b.id=s.bank_id ORDER BY s.id LIMIT 50`).all()
    return {config:this.config, running:!!this.running, rows,
      counts:Object.fromEntries(counts.map(({status,n})=>[status,n])),last:this.store.get('syncLast')}
  }
  cancel(id) {
    if (this.running) throw Error('已开始发送，请等待本次提交结束')
    return {deleted:this.store.db.prepare('DELETE FROM submissions WHERE id=?').run(id).changes}
  }
  async flush(force=false) {
    if (this.running) return this.running
    const config=this.config
    if (!config.enabled || (!force && Date.now()<this.store.get('syncNext'))) return
    const {db}=this.store
    // Persist a stable batch before the first network call. If GitHub
    // accepted the PR but the response was lost, new rows must not join it.
    const batch=this.store.transaction(()=>{
      const first=db.prepare(`SELECT id,batch FROM submissions WHERE
        (status='pending' AND due<=?) OR (?=1 AND status IN ('pending','failed')) ORDER BY id LIMIT 1`)
        .get(Date.now(),force?1:0)
      if (!first) return []
      if (!first.batch) db.prepare(`UPDATE submissions SET batch=? WHERE id IN (
        SELECT id FROM submissions WHERE batch IS NULL AND status='pending' AND due<=? ORDER BY id LIMIT 20)`)
        .run(first.id,force?Number.MAX_SAFE_INTEGER:Date.now())
      return db.prepare(`SELECT s.id,b.body FROM submissions s JOIN bank b ON b.id=s.bank_id
        WHERE s.batch=? AND s.status IN ('pending','failed') ORDER BY s.id`).all(first.batch||first.id)
    })
    if (!batch.length) return
    const files=[], ids=[]
    for (const {id,body} of batch) {
      try {
        files.push(fileFor(this.store,body))
        ids.push(id)
      } catch(err) {
        db.prepare("UPDATE submissions SET status='blocked',reason=? WHERE id=?").run(err.message,id)
      }
    }
    if (!files.length) return
    this.running=this.send(config,files,ids)
    try { return await this.running }
    finally { this.running=null }
  }
  async send(config,files,ids) {
    const {repo,fork,private:isPrivate}=config
    const {db}=this.store
    try {
      const result=await this.github.submitBatch(repo,files,{
        expectedPrivate:isPrivate,expectedFork:fork,signal:AbortSignal.timeout(120000)
      })
      const last={time:Date.now(),count:ids.length,repo,number:result.number,unchanged:!!result.unchanged}
      // Edits while the API call was in flight have different queue IDs.
      this.store.transaction(()=>{
        const remove=db.prepare('DELETE FROM submissions WHERE id=?')
        for (const id of ids) remove.run(id)
        this.store.set('syncLast',last)
        this.store.set('syncNext',Date.now()+300000)
      })
      return last
    } catch(err) {
      const message=err.name==='TimeoutError'?'GitHub 提交超时':err.message
      this.store.transaction(()=>{
        const retry=db.prepare(`UPDATE submissions SET attempts=attempts+1,reason=?,due=?,
          status=CASE WHEN attempts>=4 THEN 'failed' ELSE 'pending' END WHERE id=?`)
        for (const id of ids) retry.run(message,Date.now()+300000,id)
      })
      throw Error(message)
    }
  }
}
