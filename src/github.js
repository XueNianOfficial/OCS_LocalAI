import childProcess from 'node:child_process'
import { createHash } from 'node:crypto'
import { entryKey, serializeEntry } from './bank-review.js'

const errors = {
  401:'GitHub 登录已失效，请运行 gh auth login',
  403:'GitHub 拒绝请求，请检查仓库内容、拉取请求写权限及 API 额度',
  404:'未找到目标仓库或分支，请检查仓库名称和访问权限',
  409:'GitHub 仓库为空或存在冲突，请先检查默认分支',
  422:'GitHub 拒绝创建题库分支或拉取请求，请检查仓库规则',
  429:'GitHub 请求过于频繁，请稍后重试'
}

// Keep all question text off the command line. Only gh handles credentials.
function gh(endpoint, body, signal) {
  if (signal?.aborted) return Promise.reject(Error('题库提交已取消'))
  const args = ['api','--hostname','github.com','--method',body ? 'POST' : 'GET',endpoint]
  if (body) args.push('--input','-')
  const env = {...process.env, GH_PROMPT_DISABLED:'1', GH_NO_UPDATE_NOTIFIER:'1',
    GH_DEBUG:'', GH_FORCE_TTY:'', GH_PAGER:'', NO_COLOR:'1'}
  return new Promise((resolve,reject) => {
    const child = childProcess.execFile('gh',args,{
      env,signal,timeout:30000,windowsHide:true,shell:false,maxBuffer:8*1024*1024
    },(err,out,stderr) => {
      // gh errors and response bodies can contain repository data. Never echo them.
      if (err) {
        if (signal?.aborted) return reject(Error('题库提交已取消'))
        if (err.code==='ENOENT') return reject(Error('请安装 GitHub CLI 并运行 gh auth login'))
        if (/gh auth login|not logged in/i.test(stderr)) return reject(Error('请运行 gh auth login 登录 GitHub'))
        const status = Number(stderr.match(/HTTP (\d{3})/)?.[1])
        return reject(Object.assign(Error(errors[status] || 'GitHub 请求失败，请检查网络及 gh auth status'),{status}))
      }
      try { resolve(JSON.parse(out)) }
      catch { reject(Error('GitHub 返回的数据格式有误')) }
    })
    child.stdin?.on('error',()=>{}) // A failed gh process can close stdin early.
    child.stdin?.end(body ? JSON.stringify(body) : undefined)
  })
}

const ownerPattern = /^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?$/i

async function details(repo,signal) {
  const info = await gh('/repos/'+repo,null,signal)
  if (info?.full_name?.toLowerCase()!==repo.toLowerCase() || typeof info.private!=='boolean') {
    throw Error('GitHub 仓库地址已改变，请重新确认目标仓库')
  }
  if (info.archived || info.disabled) throw Error('GitHub 仓库已归档或停用')
  const defaultBranch = info.default_branch
  if (!defaultBranch || defaultBranch.split('/').some(part=>!part || /^\.{1,2}$/.test(part))) {
    throw Error('无法确认 GitHub 默认分支')
  }
  return info
}

async function resolveRepo(repo,signal) {
  if (typeof repo!=='string' || !/^[^/]+\/[a-z\d_.-]{1,100}$/i.test(repo)
      || !ownerPattern.test(repo.split('/')[0]) || /\/(?:\.|\.\.)$|\.git$/i.test(repo)) {
    throw Error('请使用 owner/repo 格式的 GitHub 仓库名称')
  }
  const base = await details(repo,signal)
  if (base.permissions?.push) return {base,source:base}
  if (base.private) throw Error('私有仓库需要写入权限，请检查 gh 登录的账号')
  const {login} = await gh('/user',null,signal)
  if (typeof login!=='string' || !ownerPattern.test(login)) throw Error('请用 gh auth login 登录个人账号')
  const fork = login+'/'+base.full_name.split('/')[1]
  if (fork.toLowerCase()===base.full_name.toLowerCase()) throw Error('请检查 gh 登录的账号及仓库写入权限')
  let source
  try { source = await details(fork,signal) }
  catch (err) {
    if (err.status===404) throw Error('没有写入权限，请先在 GitHub 页面将目标仓库 Fork 到个人账号，并保留原仓库名')
    throw err
  }
  if (!source.fork || !source.permissions?.push || source.private!==base.private ||
      source.parent?.full_name!==base.full_name) throw Error('同名仓库必须是可写且与目标仓库可见性一致的直属 Fork')
  return {base,source}
}

function publicInfo({base,source}) {
  return {repo:base.full_name,private:base.private,defaultBranch:base.default_branch,
    fork:source===base ? null : source.full_name}
}

export async function checkRepo(repo,{signal}={}) {
  return publicInfo(await resolveRepo(repo,signal))
}

function prepare(files) {
  if (!Array.isArray(files) || !files.length || files.length>20) throw Error('每批只能提交 1 至 20 道题')
  const seen = new Set()
  const tree = Array.from(files,file=>{
    if (typeof file?.content!=='string' || Buffer.byteLength(file.content)>65536) throw Error('无效的题库文件')
    let entry
    try { entry = JSON.parse(file.content) } catch { throw Error('题库文件应为 JSON') }
    if (serializeEntry(entry)!==file.content) throw Error('题库文件格式不规范')
    const path = 'question-bank/'+entryKey(entry)+'.json'
    if (path!==file.path || seen.has(path)) throw Error('题库文件路径不符或重复')
    seen.add(path)
    return {path,type:'blob',mode:'100644',content:file.content}
  })
  return tree.sort((a,b)=>a.path < b.path ? -1 : 1)
}

function sha(value) {
  if (typeof value!=='string' || !/^[0-9a-f]{40}$/.test(value)) throw Error('无法确认 GitHub 对象标识')
  return value
}

export async function submitBatch(repo, files, {signal,expectedPrivate,expectedFork}={}) {
  const tree = prepare(files)
  const repositories = await resolveRepo(repo,signal)
  const info = publicInfo(repositories)
  if (expectedPrivate!==undefined && info.private!==expectedPrivate) throw Error('仓库可见性已改变，请重新确认授权')
  if (expectedFork!==undefined && info.fork!==expectedFork) throw Error('题库提交目标已改变，请重新确认授权')
  const branch = 'question-bank/'+createHash('sha256').update(JSON.stringify(tree)).digest('hex')
  if ([info.defaultBranch,repositories.source.default_branch].includes(branch)) throw Error('禁止向默认分支直接提交题目')
  const api = (suffix,body)=>gh('/repos/'+info.repo+suffix,body,signal)
  const source = (suffix,body)=>gh('/repos/'+repositories.source.full_name+suffix,body,signal)
  const getHead = async (call,ref)=>sha((await call('/git/ref/heads/'+ref.split('/').map(encodeURIComponent).join('/'))).object?.sha)
  const getTree = async parent=>sha((await api('/git/commits/'+parent)).tree?.sha)
  const applyFiles = async baseTree=>sha((await source('/git/trees',{base_tree:baseTree,tree})).sha)
  const base = await getHead(api,info.defaultBranch)
  const baseTree = await getTree(base)
  const nextTree = await applyFiles(baseTree)
  if (nextTree===baseTree) return {unchanged:true}

  const owner = repositories.source.full_name.split('/')[0]
  const pulls = '/pulls?state=all&per_page=1&head='+encodeURIComponent(owner+':'+branch)
  const find = async ()=>(await api(pulls))[0]
  const result = pr=>{
    if (!Number.isSafeInteger(pr?.number) || pr.number<1) throw Error('无法确认 GitHub 拉取请求编号')
    return {url:'https://github.com/'+info.repo+'/pull/'+pr.number,number:pr.number}
  }
  // Respect previously closed submissions as well as already-open ones.
  const previous = await find()
  if (previous) return result(previous)

  const title = '题库投稿 · '+tree.length+' 道题'
  const commit = await source('/git/commits',{message:title,tree:nextTree,parents:[base]})
  try {
    await source('/git/refs',{ref:'refs/heads/'+branch,sha:sha(commit.sha)})
  } catch (err) {
    if (![409,422].includes(err.status)) throw err
    // A previous request may have published the branch but not the PR.
    // Reuse it only if it contains exactly our tree on a trusted base.
    const head = await getHead(source,branch)
    const revision = await source('/git/commits/'+head)
    const parent = sha(revision.parents?.[0]?.sha)
    let expected = nextTree
    if (parent!==base) {
      const comparison = await api('/compare/'+parent+'...'+base+'?per_page=1')
      if (comparison.status!=='ahead') throw err
      expected = await applyFiles(await getTree(parent))
    }
    if (revision.parents.length!==1 || revision.tree?.sha!==expected) throw Error('题库分支已被修改，未覆盖原分支')
  }
  try {
    return result(await api('/pulls',{title,head:info.fork ? owner+':'+branch : branch,base:info.defaultBranch,
      body:'由题栈自动提交。请检查自动审核结果，并在合并前核对答案和解析。'}))
  } catch (err) {
    if (err.status===422) {
      const concurrent = await find()
      if (concurrent) return result(concurrent)
    }
    throw err
  }
}
