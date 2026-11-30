import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const root = fileURLToPath(new URL('../', import.meta.url))
const { outputFiles: [{ text: source }] } = await build({
  absWorkingDir: root, bundle: true, write: false, platform: 'node', format: 'cjs', jsx: 'automatic',
  external: ['react', 'react/jsx-runtime'],
  stdin: { resolveDir: root, contents: `
    export * from './client/src/approval/messages';
    export * from './client/src/approval/select';
    export * from './client/src/approval/CxuApprovalCard';
  ` },
})
const bundle = { exports: {} }
new Function('require', 'module', source)(createRequire(import.meta.url), bundle)
const { approvalMessages, buildApprovalCardInput, classifyCxuApprovalKind, CxuApprovalCard, sanitizeSubject, selectCxuApproval } = bundle.exports
const h = React.createElement

const cases = [
  ['cxu-app-1', 'app', /approved applications.*automation.*Esc.*Stop/s, /已获批准的应用.*自动化.*Esc.*停止/s],
  ['cxu-site-2', 'site', /browser session state.*Sign-ins.*CAPTCHAs.*payments.*sensitive submissions/s, /浏览器会话状态.*登录.*验证码.*付款.*敏感内容提交/s],
  ['cxu-browser-access-3', 'browser-access', /local Codex runtime and browser extension.*tabs and page state.*Site access and high-risk actions/s, /本机 Codex 运行时和浏览器扩展.*标签页和页面状态.*站点.*高风险操作/s],
  ['cxu-confirm-4', 'confirm', /manual confirmation.*delete items.*make payments.*change permissions.*only.*always-allow/s, /当次确认.*删除.*付款.*变更权限.*仅对本次.*始终允许/s],
  ['cxu-browser-confirm-5', 'browser-confirm', /browser operation.*manual confirmation.*submit forms.*only.*always-allow/s, /浏览器操作.*当次确认.*提交表单.*仅对本次.*始终允许/s],
  ['cxu-browser-future-6', 'generic', /access or do.*scope or effect/s, /访问哪些内容或执行哪些操作.*范围或影响/s],
]

const svg = 'data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22/%3E'
const png = 'data:image/png;base64,iVBORw0KGgo='
const intent = { kind: 'approval', approve: '原始允许', reject: '原始拒绝' }
const question = (id = 'cxu-app-1', overrides = {}) => ({ id, question: '原始问题', detail: '原始详情', intent, ...overrides })
const pending = (item = question(), overrides = {}) => ({
  kind: 'question', key: 'question:opaque:1', questions: [item],
  snapshot: () => ({ channel: 'waterfall', closed: false }), answer: async () => {}, ...overrides,
})
const resolveEnglish = text => text.en
const cardInput = (interaction, copy = {}) => buildApprovalCardInput(selectCxuApproval(interaction), { resolveText: resolveEnglish, ...copy })

test('selector claims one cxu approval question and retains its original transport and intent', () => {
  for (const [id, kind] of cases) {
    const item = question(id)
    const interaction = pending(item)
    assert.equal(classifyCxuApprovalKind(id), kind)
    assert.deepEqual(selectCxuApproval(interaction), { pending: interaction, item, intent, kind })
    assert.equal(selectCxuApproval(interaction).pending, interaction)
  }
  for (const id of ['cxu-app', 'cxu-application-1', 'cxu-browser-1', 'cxu-']) {
    assert.equal(classifyCxuApprovalKind(id), 'generic')
  }
})

test('selector leaves foreign and malformed interactions to the composer chain', () => {
  const rejected = [
    undefined, null, false, {},
    pending(question(), { kind: 'approval' }), pending(question(), { kind: 'plan-review' }),
    pending(question(), { questions: undefined }), pending(question(), { questions: { 0: question(), length: 1 } }),
    pending(question(), { questions: [] }), pending(question(), { questions: [question(), question('cxu-site-2')] }),
    pending(null), pending(question(12)), pending(question('CXU-app-1')), pending(question('xcxu-app-1')),
    pending(question('cua-app-access')), pending(question('cua-mouse-control')),
    pending(question('ask-user-question-1', { intent: undefined })),
    pending(question('cxu-app-1', { intent: undefined })), pending(question('cxu-app-1', { intent: null })),
    pending(question('cxu-app-1', { intent: { ...intent, kind: 'plan-review' } })),
  ]
  for (const field of ['approve', 'reject']) {
    for (const invalid of [undefined, null, 1, '', '\t ']) {
      rejected.push(pending(question('cxu-app-1', { intent: { ...intent, [field]: invalid } })))
    }
  }
  for (const interaction of rejected) assert.equal(selectCxuApproval(interaction), null, JSON.stringify(interaction))
})

test('subject allows only the two data URL prefixes and a nonblank name', () => {
  for (const bad of [null, undefined, 5, 'App', {}, { name: 7, icon: svg }, { name: '  ', icon: svg }]) {
    assert.equal(sanitizeSubject(bad), undefined)
  }
  assert.deepEqual(sanitizeSubject({ name: ' App ', icon: svg, extra: 1 }), { name: ' App ', icon: svg })
  assert.deepEqual(sanitizeSubject({ name: 'Site', icon: png }), { name: 'Site', icon: png })
  const rawSvg = 'data:image/svg+xml,<svg width="50%"/>'
  assert.deepEqual(sanitizeSubject({ name: 'App', icon: rawSvg }), { name: 'App', icon: rawSvg })

  const cap = 64 * 1024
  const maxSize = png.padEnd(cap, 'A')
  assert.deepEqual(sanitizeSubject({ name: 'App', icon: maxSize }), { name: 'App', icon: maxSize })
  for (const icon of [
    undefined, null, 42, '', 'https://example.test/icon.png', 'file:///icon.png', 'blob:icon',
    'data:image/jpeg;base64,AA==', 'data:image/png,AA==', 'data:image/svg+xml;base64,AA==',
    'DATA:image/png;base64,AA==', 'javascript:alert(1)', `${png}JaVaScRiPt:`,
    'data:image/svg+xml,<ScRiPt/>', 'data:image/svg+xml,%3Cs%63ript%3e',
    'data:image/svg+xml,<svg href="j%61vascript%3A"/>',
    maxSize + 'A', svg + '界'.repeat(cap / 2),
  ]) assert.deepEqual(sanitizeSubject({ name: 'App', icon }), { name: 'App' })
})

test('each kind has matching English and Chinese risk copy with specific consequences and two paragraphs', () => {
  assert.deepEqual(Object.keys(approvalMessages.zh).sort(), Object.keys(approvalMessages.en).sort())
  for (const [id, kind, en, zh] of cases) {
    for (const [locale, expected] of [['en', en], ['zh-CN', zh]]) {
      const { warning } = cardInput(pending(question(id)), { locale })
      const dictionary = locale === 'en' ? approvalMessages.en : approvalMessages.zh
      for (const field of ['label', 'title', 'detail']) {
        const key = `approval.${kind}.${field}`
        assert.equal(warning[field], dictionary[key])
        assert.notEqual(warning[field], key)
      }
      assert.match(warning.detail, expected)
      assert.equal(warning.detail.split('\n\n').filter(Boolean).length, 2)
    }
  }
})

test('risk copy uses translated fields and falls back for missing or empty translations', () => {
  const interaction = pending()
  const t = key => ({ 'approval.app.label': 'Custom risk label', 'approval.app.detail': ' ' })[key] ?? key
  const { warning } = cardInput(interaction, { locale: 'zh-Hans', t })
  assert.deepEqual(warning, {
    label: 'Custom risk label', title: approvalMessages.zh['approval.app.title'], detail: approvalMessages.zh['approval.app.detail'],
  })
  assert.deepEqual(cardInput(interaction, { locale: 'fr', t: () => undefined }).warning, cardInput(interaction).warning)
})

test('native card input localizes display, preserves raw answers and checks a fresh snapshot on each attempt', async () => {
  let snapshot = { channel: 'waterfall', closed: false }
  let snapshotCalls = 0
  const answers = []
  const id = 'cxu-app-opaque'
  const interaction = pending(question(id, { detail: undefined, intent: {
    ...intent, approve: ' 原始允许 ', always: ' 原始始终允许 ', subject: { name: 'Editor', icon: svg },
    display: { question: { en: 'Allow the editor?' }, detail: { en: 'Read and control the editor.' }, approve: { en: 'Allow for this session' } },
  } }), {
    key: 'question:new:4',
    snapshot() { assert.equal(this, interaction); snapshotCalls++; return snapshot },
    async answer(input) { assert.equal(this, interaction); answers.push(input) },
  })
  const input = cardInput(interaction)
  assert.equal(input.requestKey, 'question:new:4')
  assert.equal(input.title, 'Allow the editor?')
  assert.equal(input.description, 'Read and control the editor.')
  assert.equal(input.allowLabel, 'Allow for this session')
  assert.deepEqual(input.subject, { name: 'Editor', icon: svg })
  assert.equal(snapshotCalls, 0)
  for (const [channel, closed, expected] of [['waterfall', false, true], ['none', false, false], ['rpc', false, true], ['rpc', true, false]]) {
    snapshot = { channel, closed }
    assert.equal(input.canAnswer(), expected)
  }
  assert.equal(snapshotCalls, 4)
  snapshot = { channel: 'waterfall', closed: false }
  await input.onAllow()
  await input.onReject()
  await input.onAlways()
  assert.deepEqual(answers, [' 原始允许 ', intent.reject, ' 原始始终允许 '].map(label => ({ answers: [{ id, selected: [label] }] })))
})

test('native input falls back per display field and forwards only safe optional data', () => {
  const interaction = pending(question('cxu-site-1', { intent: {
    ...intent, display: { question: { en: 'Allow this site?' } }, subject: { name: 'Site', icon: 'https://example.test/icon.png' },
  } }))
  const input = cardInput(interaction)
  assert.equal(input.title, 'Allow this site?')
  assert.equal(input.description, '原始详情')
  assert.equal(input.allowLabel, intent.approve)
  assert.deepEqual(input.subject, { name: 'Site' })
  const sparse = cardInput(pending(question('cxu-site-2', { detail: undefined })))
  assert.equal(sparse.title, '原始问题')
  assert.equal(sparse.description, undefined)
  assert.equal(sparse.subject, undefined)
})

test('always-allow is omitted for both one-time confirmations and for invalid labels', () => {
  for (const [id, kind] of cases) {
    const input = cardInput(pending(question(id, { intent: { ...intent, always: 'always-wire' } })))
    assert.equal(Object.hasOwn(input, 'onAlways'), kind !== 'confirm' && kind !== 'browser-confirm', kind)
  }
  for (const always of [undefined, null, false, 1, '', '  ']) {
    const input = cardInput(pending(question('cxu-app-1', { intent: { ...intent, always } })))
    assert.equal(Object.hasOwn(input, 'onAlways'), false)
  }
})

test('adapter renders the native factory once inside the capture guard', () => {
  const calls = []
  const matched = selectCxuApproval(pending(question('cxu-browser-confirm-5')))
  const markup = renderToStaticMarkup(h(CxuApprovalCard, { matched, locale: 'zh', resolveText: resolveEnglish,
    renderFactorySlot(name, input) {
      calls.push({ name, input })
      return h('section', { 'data-native-card': input.requestKey }, input.title)
    },
  }))
  assert.equal(calls.length, 1)
  assert.equal(calls[0].name, 'conversation.approval.card')
  assert.equal(calls[0].input.warning.title, approvalMessages.zh['approval.browser-confirm.title'])
  assert.match(markup, /^<div class="cxu-approval-guard" data-cxu-approval-kind="browser-confirm" style="display:contents"><section data-native-card="question:opaque:1">原始问题<\/section><\/div>$/)
})

test('capture guard stops synthetic clicks and keyboard events while passing trusted input', () => {
  const guard = CxuApprovalCard({ matched: selectCxuApproval(pending()), resolveText: resolveEnglish, renderFactorySlot: () => null })
  for (const [handler, fields] of [
    ['onClickCapture', { type: 'click' }], ['onKeyDownCapture', { type: 'keydown', key: 'Enter' }],
    ['onKeyDownCapture', { type: 'keydown', key: 'Escape' }],
  ]) {
    for (const isTrusted of [false, true]) {
      const effects = []
      const event = { ...fields, nativeEvent: { isTrusted },
        preventDefault: () => effects.push('prevent'), stopPropagation: () => effects.push('stop'),
      }
      guard.props[handler](event)
      assert.deepEqual(effects, isTrusted ? [] : ['prevent', 'stop'])
    }
  }
})

test('adapter reports missing or invalid factory without rendering a substitute', () => {
  const matched = selectCxuApproval(pending())
  for (const renderFactorySlot of [undefined, null, {}]) {
    assert.throws(() => CxuApprovalCard({ matched, resolveText: resolveEnglish, renderFactorySlot }), {
      message: '[cxu approval] renderFactorySlot is unavailable in conversation.composer',
    })
  }
})
