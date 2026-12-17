import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { entryKey, serializeEntry } from './bank-review.js'
import { identity } from './questions.js'

const bankDir = join(import.meta.dirname, '..', 'question-bank')
export const entryLimit = 64 * 1024
export const entryName = /^[a-f0-9]{64}\.json$/

export function parseCommunity(body, name) {
  if (!entryName.test(name) || !body.length || body.length>entryLimit) throw Error('题库文件无效')
  const entry = JSON.parse(body.toString('utf8'))
  if (!body.equals(Buffer.from(serializeEntry(entry))) || name !== entryKey(entry) + '.json') {
    throw Error('题库文件不符合提交格式')
  }
  return { entry, digest:createHash('sha256').update(body).digest('hex') }
}

function readEntry(path, name) {
  if (!entryName.test(name)) throw Error('题库文件名无效')
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.size < 1 || stat.size > entryLimit) throw Error('题库文件无效')
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    // Check the opened file too, and bound the read even if it grows.
    const file = fstatSync(fd)
    if (!file.isFile() || file.ino !== stat.ino || file.dev !== stat.dev) throw Error('题库文件已改变')
    const bytes = Buffer.alloc(stat.size + 1)
    if (readSync(fd, bytes, 0, bytes.length, 0) !== stat.size) throw Error('题库文件长度异常')
    return parseCommunity(bytes.subarray(0, stat.size), name)
  } finally {
    closeSync(fd)
  }
}

// Both paths apply inside a single SQLite transaction. Never replace a row
// while it is awaiting submission, including blocked and retryable entries.
export function applyCommunity(store, name, {entry,digest}, blob) {
  const key='community/'+name
  const remote='community-blob/'+name
  if (!blob && store.get(remote)) return false // An old bundled copy must not roll back an online version.
  if (store.get(key)===digest) {
    if (blob) store.set(remote,blob)
    return false // Keep a locally deleted revision deleted.
  }
  const existing=store.match(entry)
  if (existing && !['ai','community'].includes(existing.origin)) return false
  const protectedRow=store.db.prepare(`SELECT 1 FROM bank b LEFT JOIN submissions s ON s.bank_id=b.id
    WHERE b.fingerprint=? AND b.type=? AND (s.id IS NOT NULL OR json_extract(b.body,'$.origin') IN ('manual','example'))`)
    .get(identity(entry),entry.type)
  if (protectedRow) return false
  store.write({...entry,origin:'community'})
  store.set(key,digest)
  if (blob) store.set(remote,blob)
  return true
}

export function syncCommunity(store, dir = bankDir) {
  const counts = { imported:0, skipped:0, invalid:0 }
  let names
  try {
    if (!lstatSync(dir).isDirectory()) return counts
    names = readdirSync(dir)
  } catch (error) {
    if (error.code !== 'ENOENT') counts.invalid++
    return counts
  }

  for (const name of names) {
    if (!/\.json$/i.test(name)) continue
    let file
    try { file = readEntry(join(dir, name), name) }
    catch { counts.invalid++; continue }
    const apply = () => applyCommunity(store,name,file)
    const imported = store.db.isTransaction ? apply() : store.transaction(apply)
    if (imported) counts.imported++
    else counts.skipped++
  }
  return counts
}
