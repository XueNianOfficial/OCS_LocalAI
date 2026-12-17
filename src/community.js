import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { entryKey, serializeEntry } from './bank-review.js'

const bankDir = join(import.meta.dirname, '..', 'question-bank')
const limit = 64 * 1024

function readEntry(path, name) {
  if (!/^[a-f0-9]{64}\.json$/.test(name)) throw Error('题库文件名无效')
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.size < 1 || stat.size > limit) throw Error('题库文件无效')
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    // Check the opened file too, and bound the read even if it grows.
    const file = fstatSync(fd)
    if (!file.isFile() || file.ino !== stat.ino || file.dev !== stat.dev) throw Error('题库文件已改变')
    const bytes = Buffer.alloc(stat.size + 1)
    if (readSync(fd, bytes, 0, bytes.length, 0) !== stat.size) throw Error('题库文件长度异常')
    const body = bytes.subarray(0, stat.size)
    const entry = JSON.parse(body.toString('utf8'))
    if (!body.equals(Buffer.from(serializeEntry(entry))) || name !== entryKey(entry) + '.json') {
      throw Error('题库文件不符合提交格式')
    }
    return { entry, digest:createHash('sha256').update(body).digest('hex') }
  } finally {
    closeSync(fd)
  }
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
    const key = 'community/' + name
    const { entry, digest } = file
    // A local deletion leaves the digest behind. Only a new version of
    // this question will become eligible to import again.
    const apply = () => {
      if (store.get(key) === digest) return false
      const existing = store.match(entry)
      if (existing && !['ai', 'community'].includes(existing.origin)) return false
      store.write({ ...entry, origin:'community' })
      store.set(key, digest)
      return true
    }
    const imported = store.db.isTransaction ? apply() : store.transaction(apply)
    if (imported) counts.imported++
    else counts.skipped++
  }
  return counts
}
