import { expect, it } from 'vitest'
import { ComparisonModuleNames, displayModuleName } from './moduleNames.js'

const token = '#japan_vehicles:Aichi_Atsuta'
const label = 'module:engines/' + token + ':10'

function add(names, title, id = 10593, stem = 'engine_53') {
  const tank = { tankId: id, engines: [{ stem, name_en: title, 'name_zh-Hans': '爱知' }] }
  names.collect('/datasets/to/research/modules/japan.json', new TextEncoder().encode(JSON.stringify({ tanks: { test: tank } })))
}

it('resolves only exact missing module titles in either comparison direction', () => {
  for (const order of [[token, 'Aichi Atsuta'], ['Aichi Atsuta', token]]) {
    const names = new ComparisonModuleNames()
    for (const title of order) add(names, title)
    add(names, 'Other', 1)
    const row = names.forTank(10593)
    expect(displayModuleName(label, 'engines', row, 'en')).toBe('module:engines/Aichi Atsuta:10')
    expect(displayModuleName(token, 'engines', row, 'zh')).toBe('爱知')
    expect(displayModuleName(token, 'gun', row, 'en')).toBe(token)
    expect(displayModuleName(token + '.B', 'engines', row, 'en')).toBe(token + '.B')
    add(names, 'Conflicting title')
    expect(displayModuleName(token, 'engines', names.forTank(10593), 'en')).toBe(token)
  }
})

it('keeps an ambiguous localization key when different stems share it', () => {
  const names = new ComparisonModuleNames()
  add(names, token)
  add(names, 'Aichi Atsuta')
  add(names, token, 10593, 'another_engine')
  expect(displayModuleName(token, 'engines', names.forTank(10593), 'zh')).toBe(token)
})
