// OCS runs this function in the userscript. Keep it self-contained: never
// interpolate credentials, question text, or generated content into its code.
function readResult(res) {
  if (!res || res.code !== 1 || typeof res.answer !== 'string' || !res.answer.trim()) return
  // OCS renders results as HTML and converts image URLs into <img> elements.
  const text = value => value
    .replace(/<(?=[a-z!/?])/gi, '&lt;')
    .replace(/(https?):\/\/(?=\S*?\.(?:png|jpe?g|gif|bmp|webp|svg|yuketang\.cn\/ue_i\/))/gi, '$1：//')
  return [text(res.title || ''), text(res.answer), { ai: res.source === 'ai' }]
}

export function ocsConfig(origin, token) {
  const url = new URL(origin)
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(url.hostname)) {
    throw Error('OCS 题库地址应为本机 HTTP 地址')
  }
  return [{
    name: '题栈 · OCS Local AI',
    homepage: url.origin,
    url: url.origin + '/ocs/answer',
    method: 'post',
    type: 'GM_xmlhttpRequest',
    contentType: 'json', // OCS 4
    responseType: 'json', // OCS 5
    headers: { 'Content-Type': 'application/json', 'X-OCS-Token': token },
    data: { title: '${title}', options: '${options}', type: '${type}' },
    handler: 'return ' + readResult.toString()
  }]
}

export function ocsResponse({ title, answers, source }) {
  // Both OCS 4 and 5 parse a JSON array string before trying their default
  // separators. Use it for literal delimiters, array text and HTML entities.
  const encodeAsArray = answers.some(value => /===|---|[#|;；]|^\s*\[|<|https?:\/\//i.test(value))
  const answer = encodeAsArray ? JSON.stringify(answers) : answers.join('#')
  return { code: 1, title, answer, answers, source }
}
