import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { resolve, join } from 'node:path'
import { examples, identity, question, answersFor } from './questions.js'
import { PROVIDERS, normalizeProvider } from './providers.js'
import { SEARCH_PROVIDERS, normalizeSearch } from './search.js'
import { trackChange } from './submissions.js'
import { syncCommunity } from './community.js'

export const dataDir = resolve(process.env.OCS_DATA_DIR || join(import.meta.dirname, '..', 'data'))
export const newToken = () => randomBytes(24).toString('base64url')
const decode = row => row && {...JSON.parse(row.body), id:row.id, time:row.time}
const presets = {model:PROVIDERS, search:SEARCH_PROVIDERS}
const normalize = {model:normalizeProvider, search:normalizeSearch}
const defaults = {model:'lmstudio', search:'wikipedia'}

export class Store {
  constructor(dir=dataDir) {
    if (dir !== ':memory:') mkdirSync(dir, {recursive:true, mode:0o700})
    this.db = new DatabaseSync(dir === ':memory:' ? dir : join(dir, 'local.sqlite'))
    this.db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA secure_delete=ON; PRAGMA foreign_keys=ON')
    this.transaction(() => {
      this.db.exec([
        'CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY,value TEXT NOT NULL)',
        'CREATE TABLE IF NOT EXISTS bank (id INTEGER PRIMARY KEY AUTOINCREMENT, fingerprint TEXT, type TEXT, title TEXT, body TEXT, time INTEGER, UNIQUE(fingerprint,type))',
        'CREATE TABLE IF NOT EXISTS history (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT, source TEXT, body TEXT, time INTEGER)',
        'CREATE TABLE IF NOT EXISTS submissions (id INTEGER PRIMARY KEY AUTOINCREMENT, bank_id INTEGER UNIQUE NOT NULL REFERENCES bank(id) ON DELETE CASCADE, status TEXT NOT NULL, attempts INTEGER DEFAULT 0, reason TEXT, due INTEGER NOT NULL, batch INTEGER)',
        'CREATE INDEX IF NOT EXISTS bank_time ON bank(time DESC)',
        'CREATE INDEX IF NOT EXISTS history_time ON history(time DESC)'
      ].join(';'))
      if (!this.get('token')) {
        this.set('token', newToken())
        for (const q of examples) this.write({...q,origin:'example'})
      }
    })
    if (dir !== ':memory:') syncCommunity(this)
  }
  close() { this.db.close() }
  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      this.db.exec('COMMIT')
      return result
    } catch (err) {
      this.db.exec('ROLLBACK')
      throw err
    }
  }
  get(key) {
    const row = this.db.prepare('SELECT value FROM settings WHERE key=?').get(key)
    return row && JSON.parse(row.value)
  }
  set(key, value) {
    this.db.prepare('INSERT OR REPLACE INTO settings VALUES(?,?)').run(key, JSON.stringify(value))
  }
  profile(kind, type = this.get(kind) || defaults[kind]) {
    return this.get(kind+'/'+type) || normalize[kind]({type})
  }
  draft(kind, input) {
    const item = normalize[kind](input)
    if (input.apiKey === undefined) {
      const existing = this.profile(kind,item.type)
      if (existing.baseUrl === item.baseUrl) item.apiKey = existing.apiKey
    }
    return item
  }
  save(kind, input) {
    const item = this.draft(kind, input)
    const spec = presets[kind].find(x=>x.id===item.type)
    if (kind === 'model' && !item.model) throw Error('请选择或填写模型名称')
    if (spec.requiresKey && !item.apiKey) throw Error('请填写 API Key')
    this.transaction(() => {
      this.set(kind+'/'+item.type, item)
      this.set(kind,item.type)
    })
  }
  profiles(kind) {
    const profiles = presets[kind].map(spec => {
      const {apiKey,...config} = this.profile(kind,spec.id)
      return {...spec,...config,hasKey:!!apiKey,saved:!!this.get(kind+'/'+spec.id)}
    })
    return {profiles, active:this.profile(kind).type}
  }
  match(q) {
    const rows = this.db.prepare('SELECT * FROM bank WHERE fingerprint=?').all(identity(q))
      .filter(r => q.type === 'unknown' || r.type === 'unknown' || r.type === q.type)

    // OCS may send a true/false pair without a type. Judgements are indexed
    // without options, but an ordinary two-choice question must stay distinct.
    let truth
    if (['unknown','judgement'].includes(q.type) && q.options.length === 2 && !q.options.some(s=>/^[01]$/.test(s))) {
      try {
        const pair = q.options.map(s => answersFor({type:'judgement', options:[]}, s)[0])
        if (pair[0] !== pair[1]) truth = pair
      } catch { /* Not a true/false pair. */ }
      if (truth) {
        const other = q.type === 'unknown' ? 'judgement' : 'unknown'
        const extra = this.db.prepare('SELECT * FROM bank WHERE fingerprint=? AND type=?').get(identity({...q,type:other}),other)
        if (extra) rows.push(extra)
      }
    }

    // Prefer corrections to a stale exact-type AI cache, but never guess
    // between multiple equally authoritative types for an untyped request.
    const candidates = []
    for (const row of rows) {
      const entry = decode(row)
      try {
        const answers = truth && q.type === 'unknown' && entry.type === 'judgement'
          ? entry.answers.map(a => q.options[truth.indexOf(a)]) : entry.answers
        entry.answers = answersFor(q, answers)
        candidates.push(entry)
      } catch { /* An untyped answer can be incompatible with this question type. */ }
    }
    for (const origin of ['manual','example','community','ai']) {
      const matches = candidates.filter(entry => entry.origin === origin)
      if (matches.length) return matches.length === 1 ? matches[0] : matches.find(entry => entry.type === q.type)
    }
  }
  write(row) {
    const {title, type} = row
    const sql = 'INSERT INTO bank (fingerprint,type,title,body,time) VALUES (?,?,?,?,?) '+
      'ON CONFLICT(fingerprint,type) DO UPDATE SET body=excluded.body, title=excluded.title, time=excluded.time RETURNING id'
    const id = this.db.prepare(sql).get(identity(row),type,title,JSON.stringify(row),Date.now()).id
    return trackChange(this,id,row.origin==='ai'?'ai':null)
  }
  cache(q, result) {
    return this.transaction(() => {
      const entry = this.match(q)
      if (entry && entry.origin !== 'ai') return entry.id
      const {answers,explanation,sources,model,provider} = result
      return this.write({...q,answers,explanation,sources,model,provider,origin:'ai'})
    })
  }
  upsert(input, id, {imported=false}={}) {
    const q = question(input)
    const answers = answersFor(q,input.answers)
    const explanation = String(input.explanation || '').trim().slice(0,6000)
    if (id) {
      const duplicate = this.db.prepare('SELECT id FROM bank WHERE fingerprint=? AND type=? AND id!=?').get(identity(q),q.type,id)
      if (duplicate) throw Error('已有相同题目，请编辑对应记录')
      const body = JSON.stringify({...q,answers,explanation,origin:'manual'})
      const updated = this.db.prepare('UPDATE bank SET fingerprint=?,type=?,title=?,body=?,time=? WHERE id=?')
        .run(identity(q),q.type,q.title,body,Date.now(),id)
      if (!updated.changes) throw Error('题目已不存在，请刷新')
      return trackChange(this,id,'manual')
    }
    if (!imported && this.db.prepare('SELECT 1 FROM bank WHERE fingerprint=? AND type=?').get(identity(q),q.type)) {
      throw Error('已有相同题目，请编辑对应记录')
    }
    const saved = this.write({...q,answers,explanation,origin:'manual'})
    return imported ? saved : trackChange(this,saved,'manual')
  }
  record(result) {
    this.db.prepare('INSERT INTO history (title,source,body,time) VALUES(?,?,?,?)')
      .run(result.title, result.source, JSON.stringify(result), Date.now())
    this.db.exec('DELETE FROM history WHERE id <= (SELECT id FROM history ORDER BY id DESC LIMIT 1 OFFSET 1000)')
  }
  list(table, {q='',limit=20,offset=0}={}) {
    if (!['bank','history'].includes(table)) throw Error('无效的列表')
    const from = ' FROM '+table+' WHERE instr(lower(title),lower(?))>0'
    const total = this.db.prepare('SELECT count(*) n'+from).get(q).n
    const rows = this.db.prepare('SELECT *'+from+' ORDER BY time DESC,id DESC LIMIT ? OFFSET ?')
      .all(q,Math.max(1,Math.min(100,parseInt(limit)||20)),Math.max(0,parseInt(offset)||0))
    return {total,items:rows.map(decode)}
  }
  delete(table,id) {
    if (!['bank','history'].includes(table)) throw Error('无效的列表')
    return this.db.prepare('DELETE FROM '+table+' WHERE id=?').run(id).changes
  }
  stats() {
    const midnight = new Date().setHours(0,0,0,0)
    const counts = this.db.prepare("SELECT COUNT(*) today, COUNT(CASE WHEN source='local' THEN 1 END) hits FROM history WHERE time>=?").get(midnight)
    return {...counts, bank:this.db.prepare('SELECT COUNT(*) n FROM bank').get().n}
  }
}
