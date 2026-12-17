import assert from 'node:assert/strict'
import test from 'node:test'
import { Store } from '../src/store.js'
import { examples, question } from '../src/questions.js'

function fixture(t) {
  const store = new Store(':memory:')
  t.after(() => store.close())
  return store
}

test('人工更正优先于相同题干和选项下的 AI 缓存，兼容题型缺失及选项换序', t => {
  const db = fixture(t)
  for (const type of ['unknown','single']) {
    const q = question({ title:'月球是地球的什么？'+type, type, options:['恒星','卫星'] })
    db.cache(q, {answers:['恒星']})
    const other = type === 'single' ? 'unknown' : 'single'
    const id = db.upsert({...q,type:other,answers:['卫星']})
    assert.equal(db.match({...q, options:q.options.toReversed()}).id, id)
    assert.equal(db.cache(q, {answers:['恒星']}), id)
    assert.deepEqual(db.match(q).answers, ['卫星'])
  }
})

test('未知题型命中多个不同人工答案时不猜测，已知题型按兼容性匹配', t => {
  const db = fixture(t)
  const q = question({title:'选择适当项',options:['甲','乙']})
  db.cache(q, {answers:['乙']})
  db.upsert({...q,type:'single',answers:['甲']})
  db.upsert({...q,type:'multiple',answers:['甲','乙']})
  assert.equal(db.match(q), undefined)
  assert.deepEqual(db.match({...q,type:'single'}).answers, ['甲'])
  assert.deepEqual(db.match({...q,type:'multiple'}).answers, ['甲','乙'])
  assert.equal(db.match({...q,options:['甲','丙']}), undefined)
})

test('自动识别可命中标准判断题，并将答案映射回实际选项文字', t => {
  const db = fixture(t)
  const {title} = examples.find(q => q.type === 'judgement')
  for (const options of ['正确\n错误','A. 错\nB. 对','False\nTrue','√\n×']) {
    const q = question({title,options})
    const entry = db.match(q)
    assert.equal(entry.origin,'example')
    assert.deepEqual(entry.answers, [q.options.find(s=>['正确','对','True','√'].includes(s))])
  }
  for (const options of ['甲\n乙','1\n0','对\n正确','是\n不知道','对\n错\n未知']) {
    assert.equal(db.match(question({title,options})), undefined)
  }
  assert.equal(db.match(question({title,options:'对\n错',type:'single'})), undefined)
})

test('已标明判断题型时也能命中按原选项录入的人工更正', t => {
  const db = fixture(t)
  const q = question({title:'月球是恒星。',type:'judgement',options:['对','错']})
  db.cache(q,{answers:['正确']})
  db.upsert({...q,type:'unknown',options:['错','对'],answers:['错']})
  assert.deepEqual(db.match(q).answers, ['错误'])
})
