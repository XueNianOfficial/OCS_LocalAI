import test from 'node:test'
import assert from 'node:assert/strict'
import { ocsConfig, ocsResponse } from '../src/ocs.js'

const origin = 'http://127.0.0.1:3567'
const [config] = JSON.parse(JSON.stringify(ocsConfig(origin + '/', 'test-token')))
// The official AnswerWrapperHandler compiles the copied string this way.
const read = Function(config.handler)()

test('OCS configuration survives copy and paste and uses only the local token', () => {
  assert.equal(config.url, origin + '/ocs/answer')
  assert.equal(config.method, 'post')
  assert.equal(config.type, 'GM_xmlhttpRequest')
  assert.equal(config.contentType, 'json')
  assert.equal(config.responseType, 'json')
  assert.deepEqual(config.headers, { 'Content-Type': 'application/json', 'X-OCS-Token': 'test-token' })
  assert.deepEqual(config.data, { title: '${title}', options: '${options}', type: '${type}' })
  assert.doesNotMatch(config.handler, /test-token|###/)
  assert.throws(() => ocsConfig('http://127.0.0.1.example.org', 'test-token'))
})

test('OCS receives a single result with plain option text, ordered blanks and AI metadata', () => {
  for (const [answers, expected] of [
    [['队列'], '队列'],
    [['封装', '多态'], '封装#多态'],
    [['正确'], '正确'],
    [['甲', '乙', '甲'], '甲#乙#甲']
  ]) {
    const result = ocsResponse({ title: '题干', answers, source: 'ai', explanation: '独立解析' })
    assert.deepEqual(result, { code: 1, title: '题干', answers, answer: expected, source: 'ai' })
    assert.deepEqual(read(result), ['题干', expected, { ai: true }])
  }
})

test('literal separators and JSON array answers survive OCS splitAnswer', () => {
  for (const answers of [['C#', 'C++'], ['a|b'], ['[1,2]'], ['===', '---', '；', ';'], ['x < 0']]) {
    const result = ocsResponse({ title: '题干', answers, source: 'local' })
    const [title, answer, info] = read(result)
    assert.equal(title, '题干')
    assert.deepEqual(JSON.parse(answer), answers)
    assert.equal(info.ai, false)
  }
})

test('OCS display cannot interpret generated tags or auto-load image links', () => {
  const title = '<svg onload="alert(1)">'
  const answers = ['<img alt="<b>" src=x onerror="alert(1)">', 'https://example.org/tracker.png', 'https://img.yuketang.cn/ue_i/abc']
  const [question, answer] = read(ocsResponse({ title, answers, source: 'ai' }))
  assert.doesNotMatch(question, /</)
  const parts = JSON.parse(answer)
  assert.equal(parts.length, answers.length)
  assert.doesNotMatch(parts.join(''), /<|https?:\/\//)
})

test('failed and empty replies never become answers', () => {
  for (const result of [null, { code: 0, msg: '服务不可用', answer: '错误' }, { code: 1, answer: ' ' }, { code: 1 }]) {
    assert.equal(read(result), undefined)
  }
})
