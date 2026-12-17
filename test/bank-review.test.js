import assert from 'node:assert/strict'
import test from 'node:test'
import { entryKey, serializeEntry, validateEntry } from '../src/bank-review.js'
import { examples } from '../src/questions.js'

const base = { title:'地球的天然卫星是什么？', type:'single', options:['月球','火星'], answers:['月球'] }

test('shared entries keep a fixed field order, use LF and round trip', () => {
  for (const x of examples) {
    assert.deepEqual(validateEntry(x), x)
    const bytes = serializeEntry(x)
    assert.equal(bytes, JSON.stringify(x, null, 2) + '\n')
    assert.equal(serializeEntry(JSON.parse(bytes)), bytes)
  }
  const input = { ...base, options:[' A. 月球 ', ' B. 火星 '], explanation:'一\r\n二 ' }
  assert.deepEqual(validateEntry(input), {...base, explanation:'一\n二'})
  assert.equal(validateEntry(base).explanation, '')
})

test('keys are stable for changed answers, explanations, whitespace and option order', () => {
  const expected = entryKey(base)
  assert.match(expected, /^[a-f0-9]{64}$/)
  assert.equal(entryKey({...base, title:' '+base.title, answers:['火星'], options:['火星','月球'], explanation:'说明'}), expected)
  assert.notEqual(entryKey({...base, title:'另一题'}), expected)
  assert.notEqual(entryKey({...base, type:'multiple'}), expected)
  assert.notEqual(entryKey({...base, options:['红星','月球']}), expected)
  assert.equal(entryKey(examples[2]), entryKey({...examples[2], options:['错误','正确']}))
})

test('unrecognized properties, oversized fields and invalid JSON shapes fail closed', () => {
  for (const item of [null, [], false, 0, '题', {}, {...base, model:'test'}, {...base, apiKey:''},
    {...base, ['__proto__']:{unsafe:true}}, {...base, type:'other'}, {...base, title:' '},
    {...base, title:'题'.repeat(8001)}, {...base, explanation:2}, {...base, explanation:'解'.repeat(6001)},
    {...base, options:'甲\n乙'}, {...base, options:[null, '火星']}, {...base, options:['月球',' ']},
    {...base, answers:'月球'}, {...base, answers:[false]}, {...base, answers:[]},
    {...base, type:'completion', answers:Array(3).fill('答'.repeat(8000))}
  ]) assert.throws(() => serializeEntry(item))
})

test('answers must conform to the type and use choice text, never an inferred letter index', () => {
  for (const patch of [
    {options:[]}, {options:['月球']}, {options:['月球','月球']}, {options:['月球','A. 甲','A.   甲']},
    {answers:['火星','月球']}, {answers:['A']}, {answers:['A. 月球']}, {answers:['木星']},
    {type:'multiple', answers:['AB']}, {type:'multiple', answers:['月球','月球']},
    {type:'unknown', answers:['A']}, {type:'short', answers:['甲','乙']},
    {type:'judgement', options:['正确','是'], answers:['正确']},
    {type:'judgement', options:['正确','错误'], answers:['A']},
    {options:['A. A. 月球','B. B. 火星'], answers:['A. 月球']}
  ]) assert.throws(() => validateEntry({...base, ...patch}))
  assert.deepEqual(validateEntry({...base, options:['A','B'], answers:['A']}).answers, ['A'])
  assert.deepEqual(validateEntry({...base, type:'completion', options:[], answers:['C#','C#']}).answers, ['C#','C#'])
  assert.deepEqual(validateEntry({...base, type:'unknown', options:[]}).answers, base.answers)
})

test('reject likely sensitive content and active links across fields without leaking it in diagnostics', () => {
  for (const sample of ['sk-'+'X'.repeat(36), 'ghp_'+'X'.repeat(36), 'X-OCS-Token: abcdefg',
    'email@example.org', '１３８１２３４５６７８', '136-1234-5678', '11010119900101123X', '学号：abcdef',
    '<script>alert(1)</script>', '<img/onerror=demo>', '&lt;script&gt;', 'javascript:demo', 'java\nscript:demo',
    'data:text/html,test', 'https://example.org', '![图片](//example.org)', 'x\u202ey', '\ud800']) {
    for (const patch of [{title:sample}, {explanation:sample}, {options:['月球',sample]}, {options:['月球',sample],answers:[sample]}]) {
      assert.throws(() => validateEntry({...base,...patch}), err => !err.message.includes(sample))
    }
  }
  const math = '若 x < 3 且 y > 0，则 x < y 吗？'
  assert.equal(validateEntry({...base, title:math}).title, math)
})
