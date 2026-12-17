import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { Store } from '../src/store.js'
import { syncCommunity } from '../src/community.js'
import { entryKey, serializeEntry } from '../src/bank-review.js'
import { examples } from '../src/questions.js'

const item = { title:'社区同步测试题', type:'single', options:['甲','乙'], answers:['甲'], explanation:'' }
const filename = entry => entryKey(entry) + '.json'
const counts = (imported=0, skipped=0, invalid=0) => ({imported, skipped, invalid})

function fixture(t) {
  const parent = resolve(tmpdir())
  const root = mkdtempSync(join(parent, 'ocs-community-test-'))
  const dir = join(root, 'question-bank')
  mkdirSync(dir)
  const store = new Store(':memory:')
  t.after(() => {
    store.close()
    assert.equal(dirname(root), parent)
    rmSync(root,{recursive:true,maxRetries:3})
  })
  const add = entry => writeFileSync(join(dir, filename(entry)), serializeEntry(entry))
  return { root, dir, store, add }
}

test('an approved version supersedes AI and older community rows but keeps local corrections and examples', t => {
  const { store, dir, add } = fixture(t)
  store.write({...item, answers:['乙'], origin:'ai'})
  const manual = {...item, title:'已修订的题目'}
  store.upsert(manual)
  add(item)
  add({...manual, answers:['乙']})
  add({...examples[0], answers:['栈']})
  assert.deepEqual(store.transaction(() => syncCommunity(store, dir)), counts(1,2))
  const row = title => store.list('bank',{q:title}).items[0]
  assert.equal(row(item.title).origin, 'community')
  assert.deepEqual(row(item.title).answers, ['甲'])
  assert.deepEqual(row(manual.title).answers, ['甲'])
  assert.deepEqual(row(examples[0].title).answers, ['队列'])
  assert.deepEqual(syncCommunity(store,dir), counts(0,3))
  add({...item, explanation:'新的解析'})
  assert.deepEqual(syncCommunity(store,dir), counts(1,2))
  assert.equal(row(item.title).explanation, '新的解析')
})

test('deleting an imported entry stays effective after reopening SQLite', t => {
  const { root, dir, add } = fixture(t)
  add(item)
  const db = new Store(root)
  try {
    assert.deepEqual(syncCommunity(db,dir), counts(1))
    const found = db.list('bank',{q:item.title}).items[0]
    assert.equal(db.delete('bank',found.id),1)
  } finally { db.close() }
  const reopened = new Store(root)
  try {
    assert.deepEqual(syncCommunity(reopened,dir), counts(0,1))
    assert.equal(reopened.list('bank',{q:item.title}).total,0)
  } finally { reopened.close() }
})

test('skip unreadable, invalid, oversized, incorrectly named and noncanonical files in isolation', t => {
  const { root, dir, store, add } = fixture(t)
  assert.deepEqual(syncCommunity(store,join(root,'absent')), counts())
  add(item)
  const entry = {...item,title:'不符合规范'}
  writeFileSync(join(dir,'a'.repeat(64)+'.json'), serializeEntry(entry))
  writeFileSync(join(dir,filename(entry)), serializeEntry(entry).trim())
  writeFileSync(join(dir,'b'.repeat(64)+'.json'), 'a'.repeat(65537))
  writeFileSync(join(dir,'c'.repeat(64)+'.json'), '{')
  writeFileSync(join(dir,'d'.repeat(64)+'.json'), JSON.stringify({...entry,secret:'forbidden'}))
  writeFileSync(join(dir,'wrong.json'), serializeEntry(entry))
  mkdirSync(join(dir,'e'.repeat(64)+'.json'))
  assert.deepEqual(syncCommunity(store,dir), counts(1,0,7))
  assert.equal(store.list('bank',{q:entry.title}).total,0)
})

test('ignore symlinked directories and never treat file symlinks as regular entries', t => {
  const { root, dir, store } = fixture(t)
  const external = join(root,'outside')
  const link = join(root,'link')
  mkdirSync(external)
  const path = join(external,filename(item))
  writeFileSync(path,serializeEntry(item))
  symlinkSync(external,link,process.platform==='win32'?'junction':'dir')
  assert.deepEqual(syncCommunity(store,link), counts())
  try {
    symlinkSync(path,join(dir,filename(item)),'file')
  } catch (error) {
    if (process.platform==='win32' && error.code==='EPERM') return t.diagnostic('File symlink creation requires privileges on this Windows host')
    throw error
  }
  assert.deepEqual(syncCommunity(store,dir), counts(0,0,1))
})
