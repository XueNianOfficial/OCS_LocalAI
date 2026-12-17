import {icon} from './icons.js'

const intervalNames = {6:'每 6 小时',24:'每天',72:'每 3 天',168:'每周'}
const options = hours=>Object.entries(intervalNames).map(([n,label])=>
  `<option value="${n}" ${+n===hours?'selected':''}>${label}</option>`).join('')
const when = ms=>ms ? new Date(ms).toLocaleString('zh-CN',{hour12:false}) : '尚未检查'
const modeOf = config=>config.enabled ? (config.includeAI?'all':'manual') : 'off'

function choice(key,label,description,glyph,selected) {
  return `<label class="choice"><input type="radio" name="share" value="${key}" ${selected===key?'checked':''}>
    ${icon(glyph,19)}<span><b>${label}</b><small>${description}</small></span></label>`
}

// This dialog also serves as a settings editor. Never infer upload consent
// from download preferences, and don't reconfirm an unchanged destination.
export function openSetup(state,{api,escape,done}) {
  const dialog=document.querySelector('#welcome')
  const {updates,sync}=state
  const sharing=modeOf(sync)
  const first=!state.onboarded
  const hasPreferences=sync.enabled||updates.enabled||updates.lastCheck||!first
  const auto=hasPreferences?updates.enabled:true
  dialog.innerHTML=`<div class="welcome-head">
    <div class="welcome-step"><span id="step-count">1 / 2</span><span></span><span></span></div>
    <h1 id="welcome-title">${first?'欢迎使用题栈':'初始设置'}</h1>
    <p>选择题库更新和投稿方式</p>
  </div>
  <form class="wizard">
    <div id="setup-pull">
      <h2>${icon('updates')}获取社区题库</h2>
      <p>从 GitHub 下载已合并的题目，不需要登录。只更新题库，保留你手动维护的答案。</p>
      <div class="toggle-row"><div><b>自动拉取题目更新</b><p>保存后检查一次，之后按选定的频率检查。</p></div>
        <label class="switch"><input type="checkbox" aria-label="自动拉取题目更新" name="autoPull" ${auto?'checked':''}><span></span></label>
      </div>
      <label class="interval"><span>检查频率</span><select name="hours">${options(updates.intervalHours)}</select></label>
      <div class="privacy-line">${icon('lock',16)}<span>拉取不会上传本地题目。下一步可单独选择是否投稿。${sync.enabled?'当前已开启'+(sync.private?'私有':'公开')+'投稿。':''}</span></div>
    </div>
    <div id="setup-share" hidden>
      <h2>${icon('submissions')}自动投稿</h2>
      <p>投稿将以拉取请求（PR）发送到 <b>${escape(sync.repo)}</b>。只提交新维护的内容，排除历史记录和批量导入。</p>
      <div class="choices" role="radiogroup" aria-label="自动投稿范围">
        ${choice('off','关闭自动投稿','题目只保存在本机，稍后可在「题库投稿」开启。','lock',sharing)}
        ${choice('manual','仅投稿手动维护的题目','提交手动新增和修订的题目。','edit',sharing)}
        ${choice('all','手动维护的题目和 AI 新题','包括工作台、OCS 和 MCP 生成并写入题库的新题。','spark',sharing)}
      </div>
      <div class="contribute-help">
        <p>要投稿，请先安装 <a href="https://cli.github.com/" target="_blank" rel="noreferrer">GitHub CLI</a> 并运行 <code>gh auth login</code>。没有写入权限时，请先<a href="https://github.com/${escape(sync.repo)}/fork" target="_blank" rel="noreferrer">创建同名 Fork</a>。</p>
        <p id="share-warning">题干、选项、题型、答案和解析将随 PR 提交。公开仓库在审核前就可被任何人访问，请勿提交隐私或无权分享的内容。</p>
      </div>
      <label class="model-next"><input type="checkbox" name="openModel">完成后打开模型设置</label>
    </div>
    <p id="setup-error" role="alert"></p>
    <div class="buttons">
      <button type="button" name="skip" class="quiet">${hasPreferences?'保留现有设置':'跳过设置'}</button>
      <button type="button" name="previous" hidden>上一步</button>
      <button type="submit" class="primary">下一步 ${icon('arrow',16)}</button>
    </div>
  </form>`
  const $=s=>dialog.querySelector(s)
  const form=$('form'), fields=form.elements
  const submit=$('button[type=submit]'), error=$('#setup-error')
  let step=1, saving=false
  const refresh=()=>{
    fields.hours.disabled=!fields.autoPull.checked
    $('#share-warning').hidden=fields.share.value==='off'
  }
  const turn=n=>{
    step=n
    error.textContent=''
    $('#step-count').textContent=n+' / 2'
    dialog.dataset.step=n
    $('#setup-pull').hidden=n===2
    $('#setup-share').hidden=fields.previous.hidden=n===1
    submit.innerHTML=n===1?'下一步 '+icon('arrow',16):'保存并完成'
    dialog.scrollTop=0
    if (dialog.open) (n===2?$('input[name=share]:checked'):fields.autoPull).focus({preventScroll:true})
  }
  async function save(skip) {
    if (saving) return
    saving=true
    error.textContent=''
    const selection=fields.share.value, goModel=!skip&&fields.openModel.checked
    const body=skip?{skip:true}:{updates:{enabled:fields.autoPull.checked,intervalHours:+fields.hours.value}}
    const inputs=[...fields].filter(f=>!f.disabled)
    inputs.forEach(f=>f.disabled=true)
    try {
      if (!skip && selection!==sharing) {
        if (selection==='off') {
          if (!confirm('关闭投稿将取消未发送的投稿，保留本地题目和已发出的 PR。确定关闭？')) return
          body.sync={enabled:false}
        } else {
          submit.textContent='正在检查仓库…'
          const info=await api('submissions/check',{repo:sync.repo})
          if (!dialog.open) return
          const scope=selection==='all'?'手动维护和 AI 新生成':'手动维护'
          const warning=info.private?'仓库授权成员可见。':'公开投稿在审核前就对所有人可见。'
          if (!confirm(`将今后${scope}的题目自动提交至 ${info.repo}${info.fork?'（经 '+info.fork+'）':''}？\n${warning}\n仅提交有权分享的内容。`)) return
          body.sync={...info,enabled:true,includeAI:selection==='all'}
        }
      }
      submit.textContent='正在保存…'
      const result=await api('onboarding',body)
      dialog.close()
      done(result,goModel,skip)
    } catch(err) {
      error.textContent=err.message+' 可保留原有投稿选项后继续。'
      error.scrollIntoView({block:'nearest'})
    } finally {
      saving=false
      inputs.forEach(f=>f.disabled=false)
      submit.innerHTML=step===1?'下一步 '+icon('arrow',16):'保存并完成'
    }
  }
  form.onchange=refresh
  form.onsubmit=ev=>{ev.preventDefault();if (step===1) turn(2);else save(false)}
  fields.previous.onclick=()=>turn(1)
  fields.skip.onclick=()=>save(true)
  dialog.oncancel=ev=>{ev.preventDefault();save(true)}
  refresh()
  turn(1)
  if (!dialog.open) dialog.showModal()
  dialog.scrollTop=0
}

export function updateSummary(status,escape) {
  const {running,lastSuccess,error,revision,imported,invalid,total}=status
  const text=running?'检查中':error?'检查失败':!lastSuccess?'尚未更新':'检查完成'
  return `<div class="card-head"><h2>${icon('history')}最近检查</h2>
    <span class="tag ${error?'completion':lastSuccess?'judgement':''}">${text}</span></div>
    <div class="update-stats"><div><b>${total}</b>社区题目</div><div><b>${imported}</b>${error||running?'上次写入':'本次写入'}</div><div><b>${invalid}</b>未通过校验</div></div>
    <p>上次检查　${when(status.lastCheck)}</p><p>最近成功　${when(lastSuccess)}</p>
    ${revision?`<p>题库版本　<a class="link" href="https://github.com/${escape(status.repo)}/commit/${escape(revision)}" target="_blank" rel="noreferrer">${escape(revision.slice(0,8))} ${icon('upRight',14)}</a></p>`:''}
    ${error?`<div class="notice">${escape(error)}</div>`:''}
    ${lastSuccess&&!running&&!error&&!total?'<p class="empty-pull">主分支暂时没有已合并的题目。</p>':''}`
}

export function updatesPage(status,{escape,title,btn,switcher}) {
  return title('题库更新','从社区获取经审核并合并的题目，保留本地修订。',btn('setup','重新打开向导','spark'))+
    `<div class="settings-grid">
      <section class="card">
        <h2>${icon('updates')}更新方式</h2>
        <div class="toggle-row"><div><b>自动拉取题目更新</b><p>本地服务运行期间定时检查。</p></div>${switcher('pull-auto',status.enabled,'自动拉取题目更新')}</div>
        <label class="interval"><span>检查频率</span><select id="pull-hours" ${status.enabled?'':'disabled'}>${options(status.intervalHours)}</select></label>
        <div class="update-notes">
          <h4>题库来源</h4>
          <a class="link" href="https://github.com/${escape(status.repo)}" target="_blank" rel="noreferrer">${escape(status.repo)} · main ${icon('upRight',15)}</a>
          <p>只下载题目文件，不会更新程序或上传数据。关闭自动更新后仍可手动检查。</p>
          <p>分享题目请前往 <a class="link" href="#submissions">题库投稿</a>，两项设置相互独立。</p>
        </div>
        <div class="buttons">${btn('pull-now','立即检查','refresh')}${btn('save-updates','保存设置','check','primary')}</div>
      </section>
      <section id="pull-result" class="card" aria-live="polite">${updateSummary(status,escape)}</section>
    </div>`
}
