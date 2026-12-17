import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { entryKey, serializeEntry } from '../src/bank-review.js'

// Read blobs straight from Git, never checkout or import code from the PR.
const git = (...args) => execFileSync('git',args,{maxBuffer:16*1024*1024,stdio:['ignore','pipe','pipe']})
const records = (...args) => git(...args).toString().split('\0').filter(Boolean)
const pathPattern = /^question-bank\/[a-f0-9]{64}\.json$/
const inBank = name=>/^question-bank(?:\/|$)/i.test(name)

export function review(revision,base) {
  if (![revision,base].filter(Boolean).every(rev=>/^[a-f0-9]{40}$/.test(rev))) throw Error('无效的提交编号')
  const changed = base
    ? records('diff','--no-ext-diff','--no-textconv','--no-renames','--name-only','-z',base,revision)
    : records('ls-tree','-r','--name-only','-z',revision)
  const paths = changed.filter(inBank)
  if (!paths.length) return {count:0,issues:[]}
  if (base && paths.length!==changed.length) throw Error('题库与程序代码必须分开提交')
  if (base && paths.length>20) throw Error('每个题库 PR 最多提交 20 道题')
  const issues=[]
  for (const path of paths) {
    if (!pathPattern.test(path)) throw Error('题库仅接受 question-bank/<64 位小写哈希>.json')
    const tree=git('ls-tree','-l',revision,'--',path).toString().match(/^100644 blob ([a-f0-9]{40})\s+(\d+)\t/)
    if (!tree) {
      issues.push({path,reason:'只能新增或修改普通 JSON 文件，不接受删除、链接、子模块或可执行文件'})
      continue
    }
    if (+tree[2]>65536) {
      issues.push({path,reason:'单题不可超过 64 KiB'})
      continue
    }
    const content=git('cat-file','blob',tree[1])
    let entry
    try { entry=JSON.parse(content.toString('utf8')) }
    catch { issues.push({path,reason:'JSON 格式无效'}); continue }
    try {
      const expected=serializeEntry(entry)
      if (!content.equals(Buffer.from(expected))) throw Error('请使用题栈生成的规范 JSON，保留字段顺序、两空格缩进和 LF 换行')
      if (path!=='question-bank/'+entryKey(entry)+'.json') throw Error('文件名与题目指纹不一致，修改题干或选项后请重新生成')
    } catch(err) {
      issues.push({path,reason:err.message})
    }
  }
  return {count:paths.length,issues}
}

if (import.meta.main) {
  let summary
  try {
    const revision = process.env.GITHUB_SHA || git('rev-parse','HEAD').toString().trim()
    const {count,issues} = review(revision,process.env.PR_BASE)
    for (const {path,reason} of issues) console.log('::error file='+path+'::'+reason)
    if (issues.length) process.exitCode=1
    summary = count ? `检查 ${count} 道题，${issues.length} 道未通过。` : '本次没有题库变动。'
  } catch(err) {
    process.exitCode=1
    summary=err.code || err.status!=null ? '无法读取 Git 提交，请检查审核环境。' : err.message
    console.log('::error::'+summary)
  }
  console.log(summary)
  if (process.env.GITHUB_STEP_SUMMARY) {
    const msg='## 题库自动审核\n\n'+summary+'\n\n检查范围包括文件类型、题目指纹、答案与选项一致性、常见个人信息、凭据及危险内容。请在合并前人工核对答案、来源授权和隐私。\n'
    appendFileSync(process.env.GITHUB_STEP_SUMMARY,msg)
  }
}
