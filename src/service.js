import { question, parseReply, promptFor } from './questions.js'
import { chat, PROVIDERS } from './providers.js'
import { searchWeb } from './search.js'

export class Service {
  constructor(store) {
    this.store = store
    this.inflight = new Map()
  }
  async solve(input, client='web', signal) {
    const started = Date.now()
    const q = question(input)
    const local = !input.refresh && this.store.match(q)
    const search = this.store.profile('search')
    const web = input.web ?? search.enabled
    let result
    if (local && !(web && local.origin === 'ai')) {
      const {answers,explanation,sources=[],model,provider,origin,id} = local
      result = {...q,answers,explanation,sources,model,provider,origin,bankId:id,source:'local'}
    } else {
      const provider = this.store.profile('model')
      const spec = PROVIDERS.find(p=>p.id===provider.type)
      if (!provider.model || (spec.requiresKey && !provider.apiKey)) throw Error('题库未命中，请先在「模型服务」中配置答题模型')
      const key = JSON.stringify([q,provider,web && search])
      let task = this.inflight.get(key)
      if (!task) {
        if (this.inflight.size >= 6) throw Error('当前请求较多，请稍后重试')
        const controller = new AbortController()
        const deadline = AbortSignal.any([controller.signal,AbortSignal.timeout(110000)])
        task = {controller,users:0}
        task.promise = this.generate(q, provider, web && search, deadline).finally(() => {
          if (this.inflight.get(key) === task) this.inflight.delete(key)
        })
        this.inflight.set(key,task)
      }
      task.users++
      const abort = () => {
        if (!--task.users) {
          task.controller.abort()
          if (this.inflight.get(key) === task) this.inflight.delete(key)
        }
      }
      signal?.addEventListener('abort',abort,{once:true})
      try { result = await task.promise }
      finally { signal?.removeEventListener('abort',abort) }
    }
    signal?.throwIfAborted()
    const row = {...result, client, duration:Date.now()-started}
    this.store.record(row)
    return row
  }
  async generate(q, provider, search, signal) {
    let sources = [], warning = ''
    if (search) {
      try {
        sources = await searchWeb(q.title,search,{signal})
        if (!sources.length) warning = '未找到相关网页，答案仅由模型生成。'
      } catch (err) {
        signal.throwIfAborted()
        warning = err.message+' 本次仅由模型作答。'
      }
    }
    const reply = await chat(provider,{...promptFor(q,sources),signal})
    signal.throwIfAborted()
    const result = {...q,...parseReply(q,reply),source:'ai',model:provider.model,provider:provider.type,sources,warning}
    result.bankId = this.store.cache(q,result)
    return result
  }
}
