import {icon as i} from './icons.js'
import {openSetup,updatesPage,updateSummary} from './setup.js'
const $ = s=>document.querySelector(s)
const e = x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const pages={home:'搜题工作台',bank:'本地题库',history:'搜题记录',model:'模型服务',web:'联网搜索',integrations:'接入管理',updates:'题库更新',submissions:'题库投稿'}
const types={unknown:'自动识别',single:'单选题',multiple:'多选题',judgement:'判断题',completion:'填空题',short:'简答题'}
const clients={web:'工作台',mcp:'MCP',ocs:'OCS'}
const strip = x=>x.replace(/^https?:\/\//,'')
const $main=$('#main'), dialog=$('#dialog')
let state, page, timer, result, list, integration, lastAnswer, controller, routeId=0, online=true
let query='', offset=0, draft={text:'',type:'unknown',web:null}
const letters='ABCDEFGHIJKLMNOPQRSTUVWXYZ'
const labelOptions = opts=>opts.map((s,j)=>letters[j]+'. '+s).join('\n')
const fullText = row=>[row.title,labelOptions(row.options)].filter(Boolean).join('\n')
const active = kind=>state[kind].profiles.find(p=>p.id===state[kind].active)
const btn = (action,text,icon,cls='',value='')=>`<button type="button" data-act="${action}" data-value="${e(value)}" class="${cls}">${icon?i(icon,16):''}${e(text)}</button>`
const tag = type=>`<span class="tag ${type}">${type==='unknown'?'通用题':types[type]}</span>`
const title = (text,subtitle,action='')=>`<div class="page-title"><div><h1>${text}</h1><p>${subtitle}</p></div><div class="actions">${action}</div></div>`
const field = (name,content,hint='')=>`<label class="field"><span>${name}</span>${content}${hint?`<small>${hint}</small>`:''}</label>`
const formSelect = (id, data,value)=>`<select id="${id}">${Object.entries(data).map(([k,v])=>`<option value="${e(k)}" ${value===k?'selected':''}>${e(v)}</option>`).join('')}</select>`
const switcher = (id,checked,label)=>`<label class="switch"><input type="checkbox" id="${id}" aria-label="${label}" ${checked?'checked':''}><span></span></label>`
const date = n=>new Date(n).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false})
function toast(message) {
  const el=$('#toast')
  el.hidden=false
  el.textContent=message
  clearTimeout(timer)
  timer=setTimeout(()=>el.hidden=true,3200)
}
async function api(path,body,opts={}) {
  const res=await fetch('/api/'+path,{method:body?'POST':'GET',headers:{'X-Local-UI':'1','Content-Type':'application/json'},body:body==null?undefined:JSON.stringify(body),...opts})
  const data=await res.json()
  if (!res.ok) throw Error(data.error||'服务异常')
  return data
}
function modal(name,content) {
  dialog.innerHTML=`<div class="modal-title"><h2>${name}</h2><button class="icon" data-act="close" aria-label="关闭">${i('close')}</button></div>${content}`
  if (!dialog.open) dialog.showModal()
}
async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast('已复制到剪贴板') }
  catch { modal('请手动复制',`<textarea readonly rows="8">${e(text)}</textarea>`); $('dialog textarea').select() }
}
function theme(mode) {
  document.documentElement.dataset.theme=mode
  localStorage.setItem('theme',mode)
  $('#theme').innerHTML=i(mode==='light'?'moon':'sun',19)
}
theme(localStorage.getItem('theme')==='dark'?'dark':'light')
$('#menu').innerHTML=i('menu',19)
$('#help').innerHTML=i('help',17)+'使用指南'

function serviceStatus() {
  $('#service').innerHTML=`<div class="server-card"><div class="status ${online?'':'offline'}"><b></b>${online?'本地服务运行中':'本地服务已断开'}</div><div class="endpoint"><span>${strip(state.origin)}</span><button class="icon" data-act="copy-origin" title="复制服务地址" aria-label="复制服务地址">${i('copy',14)}</button></div></div><div class="version">OCS Local AI <span>v${e(state.version)}</span></div>`
}
function chrome() {
  const nav=(k)=>`<a href="#${k}" ${page===k?'aria-current="page"':''}>${i(k,19)}${pages[k]}${k==='bank'?`<small>${state.stats.bank}</small>`:''}</a>`
  const groups=['工作空间','服务配置']
  $('#nav').innerHTML=`<h3>${groups[0]}</h3>${['home','bank','history'].map(nav).join('')}<h3>${groups[1]}</h3>${['model','web','integrations','updates','submissions'].map(nav).join('')}`
  $('#crumbs').innerHTML=`<span>${groups[Object.keys(pages).indexOf(page)<3?0:1]}</span>${i('right',14)}<b>${pages[page]}</b>`
  serviceStatus()
  document.title=pages[page]+' · 题栈'
}
function home() {
  const model=active('model')
  const pending=!!controller
  $main.innerHTML=`<section class="hero">
    <div class="intro"><h1>智能搜题</h1><p>优先匹配本地题库，未命中时由 AI 解答。</p></div>
    <div class="editor">
      <div class="tabs" aria-label="选择题型">${Object.entries(types).map(([k,v])=>`<button type="button" data-act="type" data-value="${k}" aria-pressed="${draft.type===k}">${k==='unknown'?i('spark',16):''}${v}</button>`).join('')}</div>
      <textarea aria-label="题目" id="question" maxlength="8000" placeholder="在这里输入或粘贴题目，选择题可连同选项一起粘贴…" spellcheck="false">${e(draft.text)}</textarea>
      <div class="edit-tools">${btn('example','填入示例','dice','link')}${state.sync.enabled&&state.sync.includeAI?`<a class="sync-hint" href="#submissions">${i('submissions',15)}${state.sync.private?'自动投稿':'自动公开投稿'}</a>`:''}<span id="count">${draft.text.length} / 8000</span><button data-act="clear" title="清空题目" aria-label="清空题目" class="icon" ${!draft.text?'hidden':''}>${i('delete',15)}</button></div>
      <div class="toolbar">
        <button class="modelpick" data-act="pick" title="${e(model.label+' · '+(model.model||'请选择模型'))}">${i('model')}<span>${e(model.model||'选择模型')}</span>${i('down',14)}</button>
        <div class="webpick" title="未命中本地题库时，向${e(active('search').label)}发送题干">${i('web',17)}<label for="use-web">联网搜索</label>${switcher('use-web',draft.web??active('search').enabled,'联网搜索')}</div>
        <div class="submit"><kbd>Ctrl + Enter</kbd><button type="button" data-act="${pending?'stop':'solve'}" class="primary go">${pending?i('stop')+'停止':i('search',19)+'开始搜题'}</button></div>
      </div>
    </div>
  </section>
  <div id="outlet" aria-live="polite"></div>
  <div class="duo">
    <section class="card recent" id="recent">${recents()}</section>
    <section class="card connect">
      <h2>${i('integrations',19)}快速接入</h2>
      <a href="#integrations/ocs"><span class="tile blue">${i('monitor',23)}</span><div><b>OCS Desktop</b><small>获取本地题库配置</small></div>${i('right',16)}</a>
      <a href="#integrations/mcp"><span class="tile purple">${i('mcp',23)}</span><div><b>MCP 服务</b><small>供 AI 客户端调用</small></div>${i('right',16)}</a>
    </section>
  </div>`
  renderResult()
}
function recents() {
  const recent=state.recent.length>0
  const rows=recent?state.recent:state.examples
  return `<div class="card-head"><h2>${i(recent?'history':'file',19)}${recent?'最近搜题':'示例题目'}</h2><a class="link" href="${recent?'#history':'#bank'}">${recent?'全部记录':'查看题库'}${i('arrow',15)}</a></div>
  ${rows.slice(0,3).map((row,j)=>`<button class="example" data-act="${recent?'recent':'example'}" data-value="${j}">${tag(row.type)}<span class="trim">${e(row.title)}</span>${i('upRight',16)}</button>`).join('')}`
}
function answerBody(row) {
  const model=row.model||({manual:'手动录入',example:'示例题目',community:'社区题库'}[row.origin]||'本地题库')
  const options=row.options.map((o,n)=>`<div class="option ${row.answers.includes(o)?'correct':''}"><b>${letters[n]}</b>${e(o)}${row.answers.includes(o)?i('check',15):''}</div>`).join('')
  return `<div class="answer-meta">${tag(row.type)}<span>${row.source==='local'?'本地命中 · ':''}${e(model)}</span>${row.client?`<span>${clients[row.client]} · ${row.duration<1000?row.duration+' ms':(row.duration/1000).toFixed(1)+' s'}</span>`:''}</div>
    <div class="subject">${e(row.title)}</div>${options}
    <div class="solution"><strong>参考答案</strong><span>${e(row.answers.join('、'))}</span><button data-act="copy-answer" class="icon" title="复制答案" aria-label="复制答案">${i('copy',16)}</button></div>
    ${row.explanation?`<h4>答案解析</h4><div class="explain">${e(row.explanation)}</div>`:''}
    ${row.warning?`<div class="notice">${e(row.warning)}</div>`:''}
    ${sourceList(row.sources)}`
}
function sourceList(items) {
  if (!items?.length) return ''
  return `<h4>搜索来源</h4>${items.map((s,n)=>`<a class="source" href="${e(s.url)}" target="_blank" rel="noreferrer"><span>${n+1}</span>${e(s.title)}${i('upRight',15)}</a>`).join('')}`
}
function renderResult() {
  const out=$('#outlet')
  if (!out) return
  if (controller) out.innerHTML=`<div class="card loading"><span class="spinner"></span>${(draft.web??active('search').enabled)?'正在检索资料并生成答案…':'正在查询题库并生成答案…'}</div>`
  else if (result?.error) out.innerHTML=`<div class="card failure"><div>${e(result.error)}</div><a href="#model" class="link">配置模型 ${i('arrow',15)}</a></div>`
  else out.innerHTML=result?`<section class="card answer"><div class="card-head"><h2>${i('spark',20)}搜题结果</h2><div class="actions">${btn('retry','重新生成','refresh','link')}${btn('dismiss','','close','icon')}</div></div>${answerBody(result)}</section>`:''
}
function useQuestion(row,show=false) {
  draft.text=fullText(row)
  draft.type=row.type
  result=show?row:null
  if (page!=='home') location.hash='home'
  else {
    home()
    if (show) $('#outlet').scrollIntoView({block:'nearest'})
    else $('#question').focus()
  }
}
async function solve(refresh=false) {
  if (controller) return
  if (!draft.text.trim()) { $('#question').focus(); return toast('请先输入题目') }
  const request=new AbortController()
  controller=request
  const input={title:draft.text,type:draft.type,web:draft.web??active('search').enabled,refresh}
  result=null
  home()
  $('#question').readOnly=true
  $('#outlet').scrollIntoView({block:'nearest'})
  try {
    result=await api('answer',input,{signal:request.signal})
    state=await api('state')
    chrome()
  } catch(err) {
    if (err.name!=='AbortError') result={error:err.message}
  } finally {
    controller=null
    if (page==='home') {
      home()
      if (result) $('#outlet').scrollIntoView({block:'nearest'})
    }
  }
}

function settings(kind,selected) {
  const isModel=kind==='model'
  const config=state[kind], p=config.profiles.find(x=>x.id===(selected||config.active))
  const choices=Object.fromEntries(config.profiles.map(x=>[x.id,x.label+(x.saved?'  ·  已保存':'')]))
  const keyInput=p.requiresKey||isModel?field('API Key'+(p.requiresKey?'':'（可选）'),`<input id="key" autocomplete="off" type="password" placeholder="${p.hasKey?'已保存，留空沿用当前地址的密钥':'填写 API Key'}">`,p.hasKey?'换用新地址时请重新填写密钥。':'仅保存在本机 SQLite 数据库，读取设置时不回传。'):''
  const modelFields=`<div class="field"><label for="model-name">答题模型</label><div class="row"><input id="model-name" value="${e(p.model)}" placeholder="输入模型 ID 或获取模型列表" autocomplete="off">${btn('models','获取模型','refresh')}</div><div id="model-list"></div><small>请选择支持文本对话的模型。未提供列表接口时可手动填写。</small></div>`
  const searchFields=`<div class="toggle-row"><div><b>默认联网搜索</b><p>用于工作台、OCS 和 MCP 的答题请求</p></div>${switcher('enabled',p.enabled,'默认联网搜索')}</div>
    ${field('最多引用的搜索结果',`<input type="number" min="1" max="10" value="${p.limit}" id="limit">`,'每次取 1 至 10 条结果，实际数量由搜索服务决定。')}
    ${field('测试关键词','<input id="test-query" value="地球的天然卫星">')}`
  const info=isModel?['本地模型','启动 LM Studio 的本地服务，或在 Ollama 中下载对话模型，然后点击「获取模型」。','云端模型','选择供应商并填入 API Key。测试连接会发起一次简短的模型请求，可能产生费用。','自定义服务','兼容 OpenAI Chat Completions 的服务可选「自定义 OpenAI 兼容」，地址填到 /v1。']:
    ['联网范围','启用后会将题干发送给搜索服务，再将摘要和题目一起交给模型。手动录入和示例答案优先使用本地记录。','搜索来源','中文维基百科和 DuckDuckGo 无需密钥。SearXNG 需要启用 JSON 响应。','检索失败时','没有结果或网络异常时，工作台会给出提示，模型仍可单独作答。']
  $main.innerHTML=title(pages[page],isModel?'配置模型供应商，切换工作台、OCS 与 MCP 共用的答题模型。':'为模型提供可追溯的网页摘要与来源链接。')+
    `<div class="settings-grid"><section class="card form-card" id="settings" data-kind="${kind}">
      <h2>${i(page,20)}${isModel?'模型配置':'搜索配置'}</h2>
      ${field(isModel?'模型供应商':'搜索服务',formSelect('provider',choices,p.id))}
      ${field('API 基础地址',`<input type="url" id="base" value="${e(p.baseUrl)}" spellcheck="false">`)}
      ${keyInput}${isModel?modelFields:searchFields}
      <div id="feedback" aria-live="polite"></div>
      <div class="buttons">${btn('test',isModel?'测试连接':'测试搜索','bolt')}${btn('save-config','保存并启用','check','primary')}</div>
    </section><section class="card hints"><h2>${i('help')}配置说明</h2>${info.map((v,j)=>j%2?`<p>${v}</p>`:`<h4>${v}</h4>`).join('')}</section></div>`
}
function configInput() {
  const data={type:$('#provider').value,baseUrl:$('#base').value,apiKey:$('#key')?.value.trim()||undefined}
  if ($('#model-name')) data.model=$('#model-name').value.trim()
  else Object.assign(data,{enabled:$('#enabled').checked,limit:Number($('#limit').value),query:$('#test-query').value})
  return data
}
function modelOptions(models,action) {
  return `<div class="model-options">${models.map(model=>btn(action,model,'','',model)).join('')}</div>`
}
async function pickModel() {
  const p=active('model')
  modal('切换答题模型',`<p>${e(p.label)} · 保存后所有接入端将使用所选模型。</p><div class="field"><input type="search" id="filter-models" placeholder="搜索模型" aria-label="搜索模型"></div><div id="picker"><div class="loading">正在获取模型…</div></div><div class="buttons"><a class="button" data-act="close" href="#model">${i('model')}配置供应商</a></div>`)
  const area=$('#picker')
  try {
    const {models}=await api('models',p)
    area.innerHTML=models.length?modelOptions(models,'pick-model'):'未找到可用模型，请先在模型服务中安装或手动填写。'
  } catch(err) { area.textContent=err.message }
}
async function configure(action) {
  const feedback=$('#feedback'), data=configInput(), kind=$('#settings').dataset.kind
  feedback.textContent=''
  try {
    if (action==='models') {
      const {models}=await api('models',data)
      if (!feedback.isConnected) return
      $('#model-list').innerHTML=`<small>已获取 ${models.length} 个模型，点击名称即可选择</small>${modelOptions(models,'choose')}`
      if (!models.length) throw Error('没有可用模型，请先安装或手动填写。')
    } else if (action==='test') {
      const res=await api(kind+'/test',data)
      feedback.innerHTML=`<div class="ok">${i('check',16)}${res.sources?'已找到 '+res.sources.length+' 条搜索结果':'模型连接成功'}</div>${sourceList(res.sources)}`
    } else {
      await api(kind,data)
      if (kind==='search') draft.web=null
      toast('配置已保存并启用')
      await route()
    }
  } catch(err) {
    feedback.innerHTML=`<div class="notice">${e(err.message)}</div>`
  }
}

async function renderList(reset=false) {
  if (reset) { offset=0; query='' }
  const bank=page==='bank'
  const actions=bank?btn('import','导入','import')+btn('export','导出','export')+btn('new','添加题目','plus','primary')+`<input type="file" id="file" hidden accept=".json,application/json">`:btn('purge','清空记录','delete')
  $main.innerHTML=title(pages[page],bank?'管理示例、手动录入和 AI 生成的题目。':'查看工作台、OCS 和 MCP 最近 1000 次成功搜题。',actions)+
    `<section class="card table-card"><div class="list-bar"><label>${i('search',17)}<input type="search" id="query" value="${e(query)}" placeholder="搜索题目关键词" aria-label="搜索题目关键词"></label><span id="total"></span></div><div id="rows"></div></section>`
  await updateRows()
}
let listRequest=0
async function updateRows() {
  const seq=++listRequest
  const data=await api(page+'?'+new URLSearchParams({q:query,offset,limit:12}))
  if (seq!==listRequest||!$('#rows')) return
  list=data.items
  const bank=page==='bank'
  if (offset && !list.length) {offset=Math.max(0,offset-12);return updateRows()}
  $('#total').textContent='共 '+data.total+' 条'
  $('#rows').innerHTML=list.length?list.map((row,index)=>{
    const origin=bank?{ai:'AI 生成',manual:'手动录入',example:'示例题目',community:'社区题库'}[row.origin]:clients[row.client]+' · '+(row.source==='local'?'本地命中':'AI 生成')
    return `<div class="list-row"><button data-act="detail" data-value="${index}" class="row-link">${tag(row.type)}<div class="row-text"><b class="trim">${e(row.title)}</b><small class="trim">${e(row.answers.join('、'))}</small></div><div class="row-info"><span>${origin}</span><small>${date(row.time)}</small></div></button><div class="actions">${bank?`<button data-act="edit" data-value="${index}" class="icon" title="编辑" aria-label="编辑">${i('edit',16)}</button>`:''}<button data-act="delete" data-value="${index}" class="icon danger" title="删除" aria-label="删除">${i('delete',16)}</button></div></div>`
  }).join('')+`<div class="pagination"><button data-act="prev" ${offset?'':'disabled'}>上一页</button>${1+offset/12} / ${Math.ceil(data.total/12)}<button data-act="next" ${offset+12>=data.total?'disabled':''}>下一页</button></div>`:
    `<div class="empty">${i(query?'search':page,32)}<h3>${query?'未找到匹配的题目':bank?'题库还是空的':'还没有搜题记录'}</h3>${query?btn('reset-query','清空搜索','','link'):bank?btn('new','添加题目','plus','link'):'<a class="link" href="#home">前往搜题 →</a>'}</div>`
}
function edit(row) {
  modal(row?'编辑题目':'添加题目',
    (state.sync.enabled?`<div class="notice">保存后将自动投稿到${state.sync.private?'私有':'公开'}仓库 ${e(state.sync.repo)}。请确认有分享权，且不含隐私信息。</div>`:'')+
    field('题型',formSelect('edit-type',types,row?.type||'single'))+
    field('题目',`<textarea id="edit-title" rows="2" maxlength="8000">${e(row?.title)}</textarea>`)+
    field('选项（可选，每项一行）',`<textarea id="edit-options" rows="3" placeholder="A. 选项一&#10;B. 选项二">${e(row?.options.join('\n'))}</textarea>`)+
    field('参考答案',`<textarea id="edit-answer" rows="2" placeholder="多选或多空用换行分隔">${e(row?.answers.join('\n'))}</textarea>`)+
    field('答案解析（可选）',`<textarea id="edit-explain" rows="2">${e(row?.explanation)}</textarea>`)+
    `<div id="edit-error" role="alert"></div><div class="buttons">${btn('close','取消')}${btn('save-question','保存题目','check','primary',row?.id||'')}</div>`)
}
async function saveQuestion(id) {
  const type=$('#edit-type').value
  const text=$('#edit-answer').value.trim()
  const data={id:Number(id)||undefined,title:$('#edit-title').value,type,options:$('#edit-options').value,answers:type==='short'?[text]:text.split('\n').filter(Boolean),explanation:$('#edit-explain').value}
  try {
    await api('bank',data)
    dialog.close()
    toast('题目已保存')
    await route()
  } catch(err) { $('#edit-error').textContent=err.message }
}
async function exportBank() {
  const items=[]
  let data
  do {
    data=await api('bank?limit=100&offset='+items.length)
    items.push(...data.items.map(({type,title,options,answers,explanation})=>({type,title,options,answers,explanation})))
  } while (items.length<data.total&&data.items.length)
  if (!items.length) return toast('题库为空')
  const a=document.createElement('a')
  a.href=URL.createObjectURL(new Blob([JSON.stringify(items,null,2)],{type:'application/json'}))
  a.download='ocs-bank-'+Date.now()+'.json'
  a.click()
  setTimeout(()=>URL.revokeObjectURL(a.href),2000)
}
async function importBank(file) {
  if (!file) return
  if (file.size>8*1024*1024) throw Error('文件不能超过 8 MiB')
  let items
  try { items=JSON.parse((await file.text()).replace(/^\uFEFF/,'')) } catch { throw Error('请选择有效的 JSON 文件') }
  if (!Array.isArray(items)) throw Error('文件内容应为题目数组')
  if (!confirm('将导入 '+items.length+' 道题，同题型、题干和选项的答案将被覆盖。继续导入？')) return
  const res=await api('bank/import',{items})
  toast('已导入 '+res.imported+' 道题')
  await route()
}

async function integrations(seq) {
  const data=await api('integrations')
  if (seq!==routeId) return
  const mcp=location.hash.endsWith('/mcp')
  integration=JSON.stringify(mcp?data.mcp:data.ocs,null,2)
  const steps=mcp?['复制下方 JSON，合并到 AI 客户端的 MCP 配置。','重新连接服务，客户端会自动启动独立的 stdio 进程。','试着让 AI 调用 search_bank，搜索“先进先出”。']:
    ['打开 OCS Desktop 的「设置 → 脚本配置 → 通用 → 全局设置」。','进入「题库配置」，粘贴下方 JSON 数组，使用默认解析器保存。','重启受管理的浏览器，并保持本地服务运行。']
  $main.innerHTML=title('接入管理','将本地题库连接至 OCS Desktop 或支持 MCP 的 AI 客户端。')+`<div class="card integration">
    <div class="tabs"><a aria-pressed="${!mcp}" href="#integrations/ocs">${i('monitor')}OCS Desktop</a><a aria-pressed="${mcp}" href="#integrations/mcp">${i('mcp')}MCP 服务</a></div>
    <ol class="steps">${steps.map(s=>`<li>${s}</li>`).join('')}</ol>
    <div class="card-head"><h2>${mcp?'MCP 客户端配置':'OCS 题库配置'}</h2>${btn('copy-config','复制配置','copy','primary')}</div>
    <pre>${e(integration)}</pre>
    ${mcp?'支持 answer_question、search_bank、web_search 和 list_models。仅授权可信客户端，调用云端模型或搜索服务可能产生费用。':
    `<p>配置内含本地访问令牌，持有者可调用当前模型，请勿公开。重置后需要重新配置 OCS。</p>${btn('rotate','重置访问令牌','refresh','link')}`}
    </div>`
}
function help() {
  modal('使用指南',`<div class="guide"><h4>快速试用</h4><p>在工作台点击「填入示例」，再点击「开始搜题」。内置示例可以离线使用。粘贴选择题时，请将每个选项单独放一行，以 A.、B. 等开头。</p>
    <h4>接入模型和搜索</h4><p>前往<a href="#model" data-act="close">模型服务</a>，选择供应商，按需输入密钥，获取模型并保存。可选的<a href="#web" data-act="close">联网搜索</a>会将题干发送给搜索服务。</p>
    <h4>保存与校对</h4><p>AI 答案会自动写入本地题库。模型可能出错，请在<a data-act="close" href="#bank">本地题库</a>中检查与修正。仅支持文本题目。</p>
    <h4>其他客户端</h4><p>在<a href="#integrations" data-act="close">接入管理</a>复制 OCS 或 MCP 配置。请遵守课程和平台的使用规则。</p></div>
    <div class="buttons">${btn('setup','重新打开设置向导','spark')}</div>`)
}

function queueView({counts,rows,last,running}) {
  const pending=counts.pending||0, failed=counts.failed||0, blocked=counts.blocked||0
  const lastText=last?`<p class="last-pr">${date(last.time)} · ${last.count} 道题 · ${last.unchanged?'主分支已收录':`<a class="link" target="_blank" rel="noreferrer" href="https://github.com/${e(last.repo)}/pull/${last.number}">查看 PR #${last.number} 和审核结果 ${i('upRight',14)}</a>`}</p>`:''
  return `<div class="card-head"><h2>${i('history')}投稿队列</h2><div class="actions">${btn('refresh-sync','刷新','refresh','link')}${pending+failed&&!running?btn('flush','立即提交','submissions'):''}</div></div>
    <p>${running?'正在提交… · ':''}${pending} 待提交　${blocked} 被拦截　${failed} 失败</p>${lastText}
    ${rows.map(r=>`<div class="job"><div class="trim"><b class="trim">${e(r.title)}</b><small>${r.origin==='manual'?'手动维护':'AI 生成'} · ${r.status==='blocked'?'未通过本地审核':r.status==='failed'?'重试已暂停':r.attempts?'等待重试':'等待提交'}</small>${r.reason?`<p>${e(r.reason)}</p>`:''}</div>${!running?btn('cancel-job','移出队列','','link',r.id):''}</div>`).join('')}
    ${pending+failed+blocked>50?'<p>只显示前 50 条。</p>':''}`
}
async function showSync(seq) {
  const data=await api('submissions')
  if (seq!==routeId) return
  const c=data.config
  const target=c.enabled?`<a href="https://github.com/${e(c.repo)}/pulls" class="link" target="_blank" rel="noreferrer">查看 GitHub 投稿 ${i('upRight',15)}</a>`:''
  $main.innerHTML=title('题库投稿','将新增题目打包成 GitHub 拉取请求，自动审核后由维护者决定是否合并。',target)+
    `<div class="settings-grid"><div class="sync-left"><section class="card">
      <div class="card-head"><h2>${i('submissions',20)}自动提交</h2><span class="tag ${c.enabled?'judgement':''}">${c.enabled?(c.private?'私有 · 已开启':'公开 · 已开启'):'未开启'}</span></div>
      ${field('GitHub 仓库',`<input id="repo" spellcheck="false" value="${e(c.repo)}" placeholder="owner/repository">`,c.fork?'提交将经过你的 Fork · '+e(c.fork):'使用本机 GitHub CLI 登录的账号。')}
      <div class="toggle-row"><div><b>同时提交 AI 生成的题目</b><p>包含工作台、OCS 和 MCP 生成并缓存的新题。</p></div>${switcher('include-ai',c.includeAI,'同时提交 AI 生成的题目')}</div>
      <div class="notice">开启后，新手动录入及修订的题目会自动提交。公开仓库的分支和 PR 在审核前就对所有人可见。</div>
      <div id="sync-error" role="alert"></div>
      <div class="buttons">${c.enabled?btn('stop-sync','关闭自动提交'):''}${btn('enable-sync',c.enabled?'检查并更新':'检查仓库并开启','check','primary')}</div>
    </section><section class="card queue" id="queue">${queueView(data)}</section></div>
    <section class="card hints"><h2>${i('help')}投稿说明</h2>
      <h4>连接 GitHub</h4><p>安装 <a class="link" href="https://cli.github.com/" target="_blank" rel="noreferrer">GitHub CLI</a> 并执行 gh auth login。没有写权限时，请先在个人账号下创建同名 Fork。</p>
      <h4>提交范围</h4><p>仅提交题干、题型、选项、答案和解析。已有题目、批量导入、设置和搜题历史不自动提交。请确保内容可公开分享。</p>
      <h4>何时提交</h4><p>服务运行时，新题至少等待 60 秒，可从队列移出。每批最多 20 题，批次间隔 5 分钟。失败会自动重试，连续失败 5 次后可手动重试。</p>
      <h4>自动审核</h4><p>本地和 GitHub 分别检查格式、答案与选项是否匹配及常见敏感信息。规则可能遗漏隐私，答案正确性仍需人工核对。</p>
    </section></div>`
}
async function syncAction(action,id) {
  const box=$('#sync-error')
  box.textContent=''
  try {
    if (action==='enable-sync') {
      const repo=$('#repo').value.trim()
      const includeAI=$('#include-ai').checked
      const info=await api('submissions/check',{repo})
      if (!box.isConnected) return
      const note=info.private?'仅仓库授权人员可见。':'所有人都能在审核前看到投稿内容。'
      if (!confirm(`将今后手动维护${includeAI?'和 AI 生成':''}的题目自动提交至 ${info.repo}${info.fork?'（通过 '+info.fork+'）':''}？\n${note}\n仅分享自己有权发布的内容。更换仓库会清空旧队列。`)) return
      await api('submissions/config',{...info,enabled:true,includeAI})
      toast('自动提交配置已保存')
      return route()
    }
    if (action==='stop-sync') {
      if (!confirm('关闭后将取消未发出的投稿，保留本地题库和已提交的 PR。确定关闭？')) return
      await api('submissions/config',{enabled:false})
      return route()
    }
    if (action==='cancel-job') await api('submissions/'+id,null,{method:'DELETE'})
    if (action==='flush') {
      const {result}=await api('submissions/flush',{})
      toast(result?'已处理本批题目':'没有可提交的题目')
    }
    const data=await api('submissions')
    if (box.isConnected) $('#queue').innerHTML=queueView(data)
  } catch(err) {
    box.textContent=err.message
    toast(err.message)
  }
}

function showSetup() {
  dialog.close()
  openSetup(state,{api,escape:e,done:(response,goModel,skip)=>{
    Object.assign(state,response)
    toast(skip?'已保留原有设置':'初始设置已保存')
    if (goModel && page!=='model') location.hash='model'
    else route()
  }})
}
function showUpdateStatus(status) {
  state.updates=status
  if ($('#pull-result')) $('#pull-result').innerHTML=updateSummary(status,e)
}
async function pullNow() {
  showUpdateStatus({...state.updates,running:true})
  try {
    const status=await api('updates/check',{})
    showUpdateStatus(status)
    toast('检查完成，写入 '+status.imported+' 道题目')
  } catch(err) {
    showUpdateStatus(await api('updates'))
    throw err
  }
}
async function route() {
  const seq=++routeId
  const key=location.hash.slice(1).split('/')[0]
  const next=Object.hasOwn(pages,key)?key:'home'
  const changed=next!==page
  page=next
  document.body.classList.remove('expanded')
  dialog.close()
  if (changed) window.scrollTo(0,0)
  try {
    const data=await api('state')
    if (seq!==routeId) return
    state=data
    online=true
    chrome()
    if (page==='home') home()
    if (page==='bank'||page==='history') await renderList(changed)
    if (page==='model'||page==='web') settings(page==='model'?'model':'search')
    if (page==='integrations') await integrations(seq)
    if (page==='updates') $main.innerHTML=updatesPage(state.updates,{escape:e,title,btn,switcher})
    if (page==='submissions') await showSync(seq)
    if (!state.onboarded && seq===routeId && !$('#welcome').open) showSetup()
  } catch(err) {
    $main.innerHTML=`<div class="card failure">无法加载本地服务，${e(err.message)}${btn('reload','重试','refresh')}</div>`
  }
}
async function act(action,v) {
  if (controller && ['example','recent','type','clear','solve','retry'].includes(action)) return toast('请先停止当前搜题')
  switch(action) {
    case 'setup': return showSetup()
    case 'pull-now': return pullNow()
    case 'save-updates':
      showUpdateStatus(await api('updates/config',{enabled:$('#pull-auto').checked,intervalHours:+$('#pull-hours').value}))
      return toast('更新设置已保存')
    case 'enable-sync':
    case 'stop-sync':
    case 'flush':
    case 'refresh-sync':
    case 'cancel-job': return syncAction(action,v)
    case 'reload': return route()
    case 'theme': return theme(document.documentElement.dataset.theme==='dark'?'light':'dark')
    case 'menu': document.body.classList.toggle(matchMedia('(max-width: 820px)').matches?'expanded':'collapsed');break
    case 'copy-origin': return copy(state.origin)
    case 'help': return help()
    case 'close': return dialog.close()
    case 'dismiss': result=null;return renderResult()
    case 'copy-answer': return copy((dialog.open?lastAnswer:result).answers.join('\n'))
    case 'example': {
      const ex=v!==''?state.examples[Number(v)]:state.examples.find(x=>x.type===draft.type)||state.examples.find(x=>fullText(x)!==draft.text)
      return useQuestion(ex)
    }
    case 'recent': return useQuestion(state.recent[Number(v)],true)
    case 'clear': return useQuestion({title:'',type:draft.type,options:[]})
    case 'type':
      draft.type=v
      document.querySelectorAll('[data-act="type"]').forEach(el=>el.setAttribute('aria-pressed',el.dataset.value===v))
      break
    case 'solve': return solve()
    case 'stop': return controller?.abort()
    case 'retry': return solve(true)
    case 'pick': return pickModel()
    case 'pick-model':
      await api('model',{...active('model'),model:v})
      dialog.close()
      toast('答题模型已切换')
      return route()
    case 'choose': $('#model-name').value=v;$('#model-list').innerHTML='';break
    case 'test':
    case 'save-config':
    case 'models': return configure(action)
    case 'copy-config': return copy(integration)
    case 'rotate':
      if (!confirm('原有 OCS 配置将立即失效，确定重置访问令牌？')) return
      await api('rotate',{})
      toast('已重置，请重新复制配置')
      return route()
    case 'import': $('#file').click();break
    case 'export': return exportBank()
    case 'new': return edit()
    case 'edit': return edit(list[v])
    case 'save-question': return saveQuestion(v)
    case 'detail':
      lastAnswer=list[v]
      return modal('题目详情',answerBody(lastAnswer)+`<div class="buttons">${btn('reuse','在工作台打开','upRight')}${page==='bank'?btn('edit','编辑题目','edit','primary',v):''}</div>`)
    case 'reuse': dialog.close();return useQuestion(lastAnswer)
    case 'delete':
      if (!confirm('确定删除此条'+(page==='bank'?'题目':'搜题记录')+'？')) return
      await api(page+'/'+list[v].id,null,{method:'DELETE'})
      return route()
    case 'purge':
      if (!confirm('确定清空全部搜题记录？本地题库会保留。')) return
      await api('history',null,{method:'DELETE'})
      return route()
    case 'prev': offset-=12;return updateRows()
    case 'next': offset+=12;return updateRows()
    case 'reset-query': $('#query').value=query='';offset=0;return updateRows()
  }
}
document.addEventListener('click',async ev=>{
  const el=ev.target.closest('[data-act]')
  if (!el) {
    if (ev.target.closest('nav')) document.body.classList.remove('expanded')
    return
  }
  const {act:action,value=''}=el.dataset
  const busy=['models','test','save-config','save-question','pick-model','enable-sync','flush','pull-now','save-updates'].includes(action)
  if (busy) {el.disabled=true;el.classList.add('busy')}
  try { await act(action,value) }
  catch(err) {toast(err.message)}
  finally { if(busy) {el.disabled=false;el.classList.remove('busy')} }
})
let debounce
document.addEventListener('input',({target:t})=>{
  if (t.id==='question') {
    draft.text=t.value
    $('#count').textContent=t.value.length+' / 8000'
    $('[data-act="clear"]').hidden=!t.value
  }
  if (t.id==='query') {
    query=t.value
    offset=0
    clearTimeout(debounce)
    debounce=setTimeout(()=>{ if(t.isConnected) updateRows().catch(err=>toast(err.message)) },200)
  }
  if (t.id==='filter-models') document.querySelectorAll('#picker button').forEach(b=>b.hidden=!b.textContent.toLowerCase().includes(t.value.toLowerCase()))
})
document.addEventListener('change',({target:t})=>{
  if (t.id==='pull-auto') $('#pull-hours').disabled=!t.checked
  if (t.id==='use-web') draft.web=t.checked
  if (t.id==='provider') settings($('#settings').dataset.kind,t.value)
  if (t.id==='file') {importBank(t.files[0]).catch(err=>toast(err.message));t.value=''}
})
document.addEventListener('keydown',ev=>{
  if ((ev.ctrlKey||ev.metaKey)&&ev.key==='Enter'&&$('#question')&&!dialog.open&&!$('#welcome').open) {ev.preventDefault();solve()}
  if (ev.key==='Escape') document.body.classList.remove('expanded')
})
addEventListener('hashchange',route)
route()
setInterval(async ()=>{
  if (document.hidden||!state) return
  try {
    const fresh=await api('state',null,{signal:AbortSignal.timeout(4000)})
    if ($('#pull-result')) showUpdateStatus(fresh.updates)
    if ($('#queue')) {
      const queue=await api('submissions')
      if ($('#queue')) $('#queue').innerHTML=queueView(queue)
    }
    const update=state.recent[0]?.time!==fresh.recent[0]?.time || state.stats.bank!==fresh.stats.bank
    const wasOffline=!online
    online=true
    if (update || wasOffline) {
      state=fresh
      chrome()
      if ($('#recent')) $('#recent').innerHTML=recents()
      if ($('#rows')&&!dialog.open&&!$('#query').matches(':focus')) await updateRows()
    }
  } catch {online=false;serviceStatus()}
},15000)
