import { createServer } from 'node:http'
import { timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { Store, dataDir, newToken } from './store.js'
import { Service } from './service.js'
import { ocsConfig, ocsResponse } from './ocs.js'
import { listModels, chat } from './providers.js'
import { searchWeb } from './search.js'
import { examples } from './questions.js'
import * as github from './github.js'
import { Submissions } from './submissions.js'
import { CommunityUpdates } from './updates.js'
import pkg from '../package.json' with { type:'json' }

const assets = new Map(Object.entries({
  '/index.html':'text/html', '/app.js':'text/javascript', '/style.css':'text/css', '/setup.js':'text/javascript',
  '/logo.svg':'image/svg+xml', '/stack.svg':'image/svg+xml', '/icons.js':'text/javascript'
}).map(([file, type]) => [file,{type, body:readFileSync(join(import.meta.dirname,'../public',file))}]))
const allowed = (a,b) => typeof a === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) &&
  timingSafeEqual(Buffer.from(a),Buffer.from(b))

async function read(req, max=256*1024) {
  if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) throw Error('请使用 application/json')
  const chunks = []
  let length = 0
  for await (const chunk of req) {
    length += chunk.length
    if (length > max) throw Error('请求内容过大')
    chunks.push(chunk)
  }
  let data
  try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')) }
  catch { throw Error('JSON 格式有误') }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('参数应为对象')
  return data
}

function updateSettings(input) {
  if (typeof input?.enabled!=='boolean' || ![6,24,72,168].includes(input.intervalHours)) {
    throw Error('请选择有效的题库更新方式和频率')
  }
  return {enabled:input.enabled,intervalHours:input.intervalHours}
}

export function makeServer(store, remote=github, updates=new CommunityUpdates(store)) {
  const service = new Service(store)
  const sync = new Submissions(store, remote)
  const tick = () => updates.tick().catch(()=>{/* Details are available in the update panel. */})
  const configureUpdates = input => {
    updates.configure(input)
    if (input.enabled) tick()
    return updates.status()
  }
  const server = createServer(async (req,res) => {
    const port = server.address().port
    const origin = 'http://127.0.0.1:'+port
    res.setHeader('Content-Type','application/json; charset=utf-8')
    res.setHeader('Cache-Control','no-store')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('Content-Security-Policy',"default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
    const json = (object, status=200) => {
      res.statusCode = status
      res.end(JSON.stringify(object))
    }
    const controller = new AbortController()
    const {signal} = controller
    res.once('close',() => { if (!res.writableEnded) controller.abort() })
    let ocs = false
    try {
      const {host,origin:requestOrigin} = req.headers
      if (!['127.0.0.1:'+port,'localhost:'+port].includes(host)) return json({error:'无效的 Host'},403)
      const {pathname:path,searchParams} = new URL(req.url,origin)
      const get = req.method==='GET', post = req.method==='POST', head = req.method==='HEAD'
      if (path === '/ocs/answer') {
        if (head) return json({})
        if (!post) return json({error:'请使用 POST'},405)
        if (!allowed(req.headers['x-ocs-token'],store.get('token'))) return json({code:0,msg:'请重新复制 OCS 题库配置'},401)
        ocs = true
        const {title,options,type} = await read(req)
        const result = await service.solve({title,options,type},'ocs',signal)
        return json(ocsResponse(result))
      }
      if (requestOrigin && requestOrigin !== 'http://'+host) return json({error:'不接受跨站请求'},403)
      const asset = assets.get(path==='/'?'/index.html':path)
      if ((get || head) && asset) {
        res.setHeader('Content-Type',asset.type+'; charset=utf-8')
        return res.end(asset.body)
      }
      if (path==='/health' && (get || head)) return json({ok:true,name:pkg.name,version:pkg.version})
      if (req.headers['x-local-ui']!=='1') return json({error:'请从本地控制台访问'},403)
      const query = Object.fromEntries(searchParams)
      if (get && path === '/api/state') {
        return json({origin,model:store.profiles('model'),search:store.profiles('search'),stats:store.stats(),sync:sync.config,
          version:pkg.version,onboarded:!!store.get('onboarded'),updates:updates.status(),
          recent:store.list('history',{limit:4}).items, examples:examples.map(({title,options,type})=>({title,options,type}))})
      }
      if (get && path === '/api/integrations') {
        const mcp = {command:process.execPath,args:[join(import.meta.dirname,'mcp.js')]}
        if (process.env.OCS_DATA_DIR) mcp.env = {OCS_DATA_DIR:dataDir}
        return json({ocs:ocsConfig(origin,store.get('token')),mcp:{mcpServers:{'ocs-local-ai':mcp}}})
      }
      if (post && path === '/api/rotate') {
        store.set('token',newToken())
        return json({ok:true})
      }
      if (get && ['/api/bank','/api/history'].includes(path)) return json(store.list(path.slice(5),query))
      if (get && path==='/api/submissions') return json(sync.status())
      if (get && path==='/api/updates') return json(updates.status())
      if (req.method==='DELETE') {
        const job = /^\/api\/submissions\/(\d+)$/.exec(path)
        if (job) return json(sync.cancel(Number(job[1])))
        const match = /^\/api\/(bank|history)\/(\d+)$/.exec(path)
        if (match) return json({deleted:store.delete(match[1],Number(match[2]))})
        if (path==='/api/history') return json({deleted:store.db.prepare('DELETE FROM history').run().changes})
      }
      if (!post) return json({error:'找不到接口'},404)
      const body = await read(req,path==='/api/bank/import'?8*1024*1024:undefined)
      if (path==='/api/updates/check') return json(await updates.check())
      if (path==='/api/updates/config') return json(configureUpdates(updateSettings(body)))
      if (path==='/api/onboarding') {
        if (body.skip!==true) {
          const settings=updateSettings(body.updates)
          if (body.sync!==undefined) {
            if (typeof body.sync?.enabled!=='boolean' ||
                (body.sync.enabled && typeof body.sync.includeAI!=='boolean')) throw Error('请选择有效的投稿范围')
            await sync.configure(body.sync)
          }
          configureUpdates(settings)
        }
        store.set('onboarded',true)
        return json({onboarded:true,updates:updates.status(),sync:sync.config})
      }
      if (path==='/api/submissions/check') return json(await remote.checkRepo(body.repo))
      if (path==='/api/submissions/config') return json(await sync.configure(body))
      if (path==='/api/submissions/flush') return json({result:await sync.flush(true)})
      if (path==='/api/answer') return json(await service.solve(body,'web',signal))
      if (path==='/api/bank') {
        const id = store.transaction(()=>store.upsert(body,body.id))
        return json({id})
      }
      if (path==='/api/bank/import') {
        if (!Array.isArray(body.items) || !body.items.length || body.items.length>5000) throw Error('请提交 1 至 5000 道题的数组')
        store.transaction(()=>body.items.forEach((row,i)=>{
          try { store.upsert(row,undefined,{imported:true}) } catch(err) { throw Error('第 '+(i+1)+' 题导入失败，'+err.message) }
        }))
        return json({imported:body.items.length})
      }
      if (path==='/api/models') return json({models:await listModels(store.draft('model',body),{signal})})
      if (path==='/api/model/test') {
        await chat(store.draft('model',body),{user:'仅回复 OK',signal})
        return json({ok:true})
      }
      if (path==='/api/search/test') {
        const sources = await searchWeb(body.query,store.draft('search',body),{signal})
        return json({sources})
      }
      if (path==='/api/model' || path==='/api/search') {
        store.save(path.slice(5),body)
        return json({ok:true})
      }
      return json({error:'找不到接口'},404)
    } catch(err) {
      if (res.destroyed || res.writableEnded) return
      const msg = err.code?.startsWith?.('ERR_SQLITE') ? '本地数据库操作失败，请稍后重试' : err.message
      if (ocs) json({code:0,msg})
      else json({error:msg},400)
    }
  })
  server.headersTimeout = 15000
  server.requestTimeout = 30000
  const timer=setInterval(()=>sync.flush().catch(()=>{/* The queue stores retry details for the UI. */}),15000)
  timer.unref()
  const updateTimer=setInterval(tick,60000)
  updateTimer.unref()
  server.once('listening',tick)
  server.once('close',()=>{
    clearInterval(timer)
    clearInterval(updateTimer)
    updates.close()
  })
  return server
}

if (import.meta.main) {
  const port = Number(process.env.PORT || 3721)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('无效的 PORT')
  const url = 'http://127.0.0.1:'+port
  const store = new Store()
  const server = makeServer(store)
  const open = () => {
    if (process.argv.includes('--open')) {
      const [command,...args] = process.platform==='win32' ? ['rundll32.exe','url.dll,FileProtocolHandler',url] :
        [process.platform==='darwin'?'open':'xdg-open',url]
      spawn(command,args,{windowsHide:true,detached:true,stdio:'ignore'}).on('error',()=>console.log('请手动打开 '+url)).unref()
    }
  }
  server.on('error',async err=>{
    store.close()
    if (err.code==='EADDRINUSE') {
      const current = await fetch(url+'/health',{signal:AbortSignal.timeout(1500),redirect:'error'}).then(r=>r.json()).catch(()=>null)
      if (current?.name==='ocs-local-ai') {
        console.log('题栈正在运行 '+url)
        return open()
      }
      console.error('端口被占用，请设置 PORT 环境变量后重试')
    } else console.error(err.message)
    process.exitCode=1
  })
  server.listen(port,'127.0.0.1',()=>{
    console.log('题栈 · OCS Local AI v'+pkg.version+'  '+url+'   Ctrl+C 停止服务')
    open()
  })
}
