import { createHash } from 'node:crypto'
import { answersFor, identity, question, types } from './questions.js'

const fields = ['title', 'type', 'options', 'answers', 'explanation']
const format = entry => JSON.stringify(entry, null, 2) + '\n'
const comparable = value => value.replace(/\s+/g, ' ').trim()

// Only examine text. Never resolve a URL, render markup or echo a rejected
// value in a workflow log. These checks cannot identify all private data.
const secrets = [
  /(?:sk-[\w-]{12,}|gh[pousr]_\w{12,}|github_pat_\w{12,}|AKIA[A-Z0-9]{16}|AIza[\w-]{30,})/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----|bearer\s+[a-z0-9._~+/-]{8,}/i,
  /(?:api[_ -]?key|access[_ -]?token|x-ocs-token|password|secret|token|密钥|密码)["']?\s*[:=]\s*["']?[^\s"']{4,}/i,
  /[\w.+%-]{1,64}@[\w.-]{1,253}\.[a-z]{2,}/i,
  /(?<!\d)(?:1[3-9]\d[- ]?\d{4}[- ]?\d{4}|[1-9]\d{5}(?:19|20)\d{2}[01]\d[0-3]\d{4}[\dx])(?!\d)/i,
  /(?:学号|身份证号?|联系电话|手机号?|准考证号|姓名)\s*[:=]\s*\S{2,}/
]
const markup = /<(?:[!/?]|[a-z][\w:-]*(?:[/>]|\s+[\w:-]+(?:\s*=|[\s/>])))|&(?:lt|#0*60|#x0*3c);\/?[a-z!]/i
const external = /(?:https?|ftp|file):\/\/|(?:java|vb)script:|data:(?:image|text|application)\/|www\.|\]\(\/\//i

function text(value, max, optional = false) {
  if (typeof value !== 'string' || value.length > max || (!optional && !value.trim())) {
    throw Error('题库字段必须为长度合规的文本，只有解析可留空')
  }
  if (!value.isWellFormed() || /[\p{Cf}\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(value)) {
    throw Error('题目含有不可见字符或控制字符')
  }
  const normalized = value.normalize('NFKC')
  if (secrets.some(pattern => pattern.test(normalized))) throw Error('疑似包含密钥或个人信息')
  const compact = normalized.replace(/\s/g, '')
  if (markup.test(normalized) || external.test(compact)) {
    throw Error('题目中不能包含 HTML、脚本或外部链接')
  }
  return value.replace(/\r\n?/g, '\n').trim()
}

function strings(input, maxCount, maxLength) {
  if (!Array.isArray(input) || input.length > maxCount) throw Error('选项或答案数组格式或数量有误')
  return Array.from(input, item => text(item, maxLength))
}

export function validateEntry(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).some(k => !fields.includes(k))) {
    throw Error('每题只允许 title、type、options、answers 和 explanation 字段')
  }
  if (!types.includes(raw.type)) throw Error('题型无效')
  const q = question({
    title: text(raw.title, 8000),
    type: raw.type,
    options: strings(raw.options, 26, 2000)
  })
  const values = strings(raw.answers, 100, 8000)
  const explanation = text(raw.explanation === undefined ? '' : raw.explanation, 6000, true)
  const { title, type, options } = q
  if (question(q).options.some((option, index) => option !== options[index])) throw Error('请删除重复的选项编号')
  const choice = type === 'single' || type === 'multiple' || (type === 'unknown' && options.length > 0)
  if (choice) {
    if (options.length < 2 || new Set(options.map(comparable)).size !== options.length) {
      throw Error('选择题需要至少两个互不重复的选项')
    }
    // Runtime parsing can expand labels like "AC". Shared answers must
    // already be option text so that reordering the list is unambiguous.
    if (values.some(v => !options.includes(v)) || new Set(values).size !== values.length) {
      throw Error('选择题答案须为不重复的选项原文')
    }
  }
  if (type === 'judgement' && options.length) {
    const labels = options.map(v => answersFor({ type, options:[] }, [v])[0])
    if (labels.length !== 2 || new Set(labels).size !== 2) throw Error('判断题选项应分别表示正确和错误')
  }
  if (type === 'judgement' && !['正确', '错误'].includes(values[0])) throw Error('判断题答案须为正确或错误')
  if ((type === 'short' || type === 'judgement') && values.length !== 1) throw Error('该题型只能有一个答案')
  const entry = { title, type, options, answers:answersFor(q, values), explanation }
  if (Buffer.byteLength(format(entry)) > 65536) throw Error('单道题的文件不能超过 64 KiB')
  return entry
}

export function entryKey(entry) {
  const q = question(entry)
  return createHash('sha256').update(q.type + '\n' + identity(q)).digest('hex')
}

export function serializeEntry(entry) {
  return format(validateEntry(entry))
}
