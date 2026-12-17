import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { review } from '../scripts/review-bank.js'
import { entryKey, serializeEntry } from '../src/bank-review.js'
import { examples } from '../src/questions.js'

test('GitHub 审核直接检查临时 Git 提交，拒绝混合提交、错误内容和特殊文件', () => {
  const parent = resolve(tmpdir())
  const repo = mkdtempSync(join(parent,'ocs-review-'))
  const cwd = process.cwd(), env = process.env
  try {
    process.chdir(repo)
    process.env = Object.fromEntries(Object.entries(env).filter(([k]) => !/^GIT_/i.test(k)))
    process.env.GIT_CONFIG_GLOBAL = join(repo,'empty-git-config')
    process.env.GIT_CONFIG_NOSYSTEM = '1'
    const git = (...args) => execFileSync('git',args,{encoding:'utf8'}).trim()
    git('init','--quiet','--object-format=sha1')
    const commit = () => git('-c','user.name=Reviewer','-c','user.email=test@example.org',
      'commit-tree',git('write-tree'),'-m','test')
    const add = (path, content, mode='100644') => {
      const oid = execFileSync('git',['hash-object','-w','--stdin'],{input:content,encoding:'utf8'}).trim()
      git('update-index','--add','--cacheinfo',mode+','+oid+','+path)
    }
    const entry = examples[0], body = serializeEntry(entry)
    const path = 'question-bank/'+entryKey(entry)+'.json'
    const empty = commit()
    add(path,body)
    const valid = commit()
    assert.deepEqual(review(valid,empty),{count:1,issues:[]})
    assert.deepEqual(review(valid),{count:1,issues:[]})
    assert.match(review(empty,valid).issues[0].reason,/删除/)
    for (const [content, reason, mode] of [
      [serializeEntry(examples[1]),/指纹/],
      [JSON.stringify({...entry,answers:['不存在']}),/选项/],
      [JSON.stringify({...entry,explanation:'<script>alert(1)</script>'}),/脚本/],
      [body.trim(),/规范 JSON/],
      ['{',/格式无效/],
      ['x'.repeat(65537),/64 KiB/],
      ['../file',/链接/,'120000'],
      [body,/可执行文件/,'100755']
    ]) {
      add(path,content,mode)
      assert.match(review(commit(),empty).issues[0].reason,reason)
    }
    add(path,body)
    add('src/app.js','throw Error("never execute PR code")')
    assert.throws(()=>review(commit(),empty),/分开提交/)
  } finally {
    process.env = env
    process.chdir(cwd)
    assert.equal(dirname(repo),parent)
    rmSync(repo,{recursive:true,maxRetries:3})
  }
})
