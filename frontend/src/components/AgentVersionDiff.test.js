// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { DIALOG_INLINE_KEY } from '../shared/dialog.js'

const VERSIONS = [
  { id: '11.21.0_1', label: '11.21.0_1', release: '20261125-ui1', manifest_sha256: 'a'.repeat(64), status: 'active' },
  { id: '11.22.0', label: '11.22.0', release: '20261126-mechanics1', manifest_sha256: 'b'.repeat(64), status: 'active' },
  { id: '11.4.0.138-r5', label: 'Preview', release: 't11r3', manifest_sha256: 'c'.repeat(64), variant: 'test', status: 'active' },
]
const PAIR = {
  id: '11.21.0_1__11.22.0',
  from: { dataset: '11.21.0_1', label: '11.21.0_1', release: '20261125-ui1', manifestSha256: VERSIONS[0].manifest_sha256 },
  to: { dataset: '11.22.0', label: '11.22.0', release: '20261126-mechanics1', manifestSha256: VERSIONS[1].manifest_sha256 },
  path: '11.21.0_1/20261125-ui1/11.22.0/20261126-mechanics1', counts: {},
}

const TANK_ROW = {
  id: 3889,
  name: 'WZ-132',
  tier: 8,
  nation: 'china',
  type: 'lightTank',
  status: 'changed',
  categories: ['survivability', 'armor'],
  chips: [{ path: 'hp', old: 1000, new: 1100 }],
  detail: 'tanks/3889.json',
}

const ADDED_TANK = { id: 23681, name: 'TBT', tier: 9, nation: 'european', type: 'heavyTank', status: 'added', premium: true }

const RESEARCH_ONLY = { id: 4449, name: 'IS-2 Pravda SP', status: 'changed', categories: ['research'], detail: 'tanks/4449.json' }

const MODEL_ONLY = { id: 4385, name: 'T32', tier: 8, nation: 'usa', type: 'heavyTank' }

const MAP_ROW = {
  mapId: 1,
  key: 'karelia',
  display: 'Rockfield',
  variantIds: [1],
  categories: ['scenery'],
  counts: { destructibleHealthChanged: 0, sceneryOld: 1416, sceneryNew: 1415, sceneryAdded: 0, sceneryRemoved: 1, grassOld: 60000, grassNew: 60000 },
  detail: 'maps/1.json',
}

const SUMMARY = {
  schema: 1,
  pair: PAIR.id,
  meta: { tool: 'version_diff.py', toolVersion: '0.1.0' },
  counts: {
    tanks: { added: 3, removed: 0, changed: 19, armorChanged: 5, modelOnly: 1, technicalOnly: 493 },
    maps: { added: 0, removed: 0, changed: 1 },
    items: {
      files: {
        consumables: { added: 0, removed: 0, changed: 4, schema: { added: {}, removed: {} } },
        skills: { added: 0, removed: 0, changed: 0, schema: { added: { 'effects.lobbyIcon': 20 }, removed: {} } },
      },
      techTree: { addedNodes: 0, removedNodes: 0, addedEdges: 0, removedEdges: 0, changedEdges: 0 },
    },
    schema: { added: { mechanics: 187, 'stats.clip': 249 }, removed: {} },
    presentation: { tankImagesChanged: 739, map2dChanged: 40, coverChanged: 40, groundChanged: 39 },
    artifacts: { modelChanged: 10, suspensionChanged: 1, treadChanged: 0, dataFilesAdded: ['data/tankMechanics.json'] },
  },
  equalizer: [{
    id: 3889, name: 'WZ-132', tier: 8, nation: 'china', type: 'lightTank',
    factors: { armor: { old: 3.64, new: 3.1 } },
    detail: 'tanks/3889.json',
  }],
  equalizerMeta: { comparable: true, from: { source: 'data/equalizer.json', clientVersion: '11.21.0' }, to: { source: 'data/equalizer.json', clientVersion: '11.22.0' } },
  tanks: [TANK_ROW, ADDED_TANK, RESEARCH_ONLY],
  modelOnly: [MODEL_ONLY],
  maps: [MAP_ROW],
  mapsAdded: [],
  mapsRemoved: [],
  mapsPresentationOnly: [],
  unresolved: [],
}

const TANK_DETAIL = {
  schemaVersion: 1,
  tankId: 3889,
  identity: { name: 'WZ-132', tier: 8, nation: 'china', type: 'lightTank' },
  categories: ['firepower'],
  changes: [{ path: 'hp', category: 'survivability', old: 1000, new: 1100 }],
  chips: [],
  armor: {
    summary: { 'hull.front': { old: 100, new: 120 } },
    model: {
      plates: [{ module: 'hull', plate: '3', old: 20, new: 30 }],
      addedPlates: [], removedPlates: [], primary: [], spaced: [], chassis: [], changed: true,
    },
  },
  configs: {
    changed: true,
    configs: [{
      key: { turret: '', gun: '85 mm Škoda 29', gunLocal: 106, turretLocal: 94 },
      changes: [{ path: 'shells.ap.penetration', category: 'firepower', old: 200, new: 210 }],
      schema: { added: {}, removed: {} },
    }],
    unpairedOld: [],
    unpairedNew: [],
  },
  research: { changed: false, changes: [], modulesAdded: [], modulesRemoved: [], unpaired: [], unresolved: [] },
  geometry: {},
  artifacts: {},
  schema: { added: {}, removed: {} },
  unresolved: [],
}

const MAP_DETAIL = {
  schema: 1,
  mapId: 1,
  from: { key: 'karelia', display: 'Rockfield', variantIds: [1] },
  to: { key: 'karelia', display: 'Rockfield', variantIds: [1] },
  categories: ['scenery'],
  files: { terrain: false, groundLayers: false, scenery: true, grass: false, lighting: false, destructibles: false },
  destructibles: { instancesAdded: 0, instancesRemoved: 0, healthChanged: 0, collisionTypeChanged: 0, prototypeChanged: 0, renamed: 0, moved: 0, healthChanges: [] },
  presentation: { ground: true, mini: false, map2d: true, cover: true },
  preview: { fromKey: 'karelia', toKey: 'karelia' },
}

const mocks = vi.hoisted(() => ({
  state: null,
  loadVersionDiffCatalog: vi.fn(),
  fetchPairSummary: vi.fn(),
  fetchTankDiff: vi.fn(),
  fetchMapDiff: vi.fn(),
  navigateToDataset: vi.fn(),
}))

vi.mock('../composables/useDataVersion.js', async importOriginal => ({
  ...await importOriginal(),
  navigateToDataset: mocks.navigateToDataset,
}))

vi.mock('../composables/useVersionDiff.js', async importOriginal => {
  const { createDiffPair } = await importOriginal()
  const { ref } = await import('vue')
  mocks.state = ref({ status: 'loading', versions: [], defaultId: null, error: null })
  mocks.loadVersionDiffCatalog.mockImplementation(async () => mocks.state.value)
  mocks.fetchPairSummary.mockImplementation(async () => SUMMARY)
  mocks.fetchTankDiff.mockImplementation(async () => TANK_DETAIL)
  mocks.fetchMapDiff.mockImplementation(async () => MAP_DETAIL)
  return {
    createDiffPair, versionDiffCatalogState: mocks.state,
    loadVersionDiffCatalog: mocks.loadVersionDiffCatalog,
    fetchPairSummary: mocks.fetchPairSummary,
    fetchTankDiff: mocks.fetchTankDiff,
    fetchMapDiff: mocks.fetchMapDiff,
    fetchMatchingTopConfig: vi.fn(async () => undefined),
    fetchDatasetParamsFormat: vi.fn(async () => ({ maxHealth: {}, gunShellReloadTime: { biggerIsBetter: false } })),
    fetchDatasetTank: vi.fn(async () => ({
      hp: 2050, speed_forward: 40, speed_reverse: 14,
      armor: { hull: { front: 125, sides: 70, rear: 50 } },
      configs: [{ reload_time: 12, is_burst: true, burst_size: 5, burst_interval: 0.2, view_range: 250,
        shells: [{ type: 'ap', penetration: 242, damage: 80 }] }],
    })),
    fetchDatasetTankCrops: vi.fn(async () => ({
      23681: { canvas_w: 256, canvas_h: 128, x: 20, y: 20, w: 200, h: 90 },
    })),
    datasetAssetUrl: (dataset, path) => `https://assets.test/v/${dataset}${path}`,
    datasetTankImageUrl: (dataset, tankId) => `https://assets.test/v/${dataset}/tank_images/${tankId}.webp`,
    datasetMap2dUrl: (dataset, key) => `https://assets.test/v/${dataset}/map2d/${key}.webp`,
    datasetCoverUrl: (dataset, key) => `https://assets.test/v/${dataset}/cover/${key}.webp`,
    pairAssetUrl: (pair, rel) => `https://assets.test/diffs/${pair.path}/${rel}`,
  }
})

vi.mock('vue-i18n', async () => {
  const { ref } = await import('vue')
  return {
    useI18n: () => ({
      t: (key, params) => (params ? `${key}:${JSON.stringify(params)}` : key),
      te: key => key.startsWith('versionDiff.categories.'),
      locale: ref('zh'),
    }),
  }
})

import AgentVersionDiff from './AgentVersionDiff.vue'
import AppSelectMenu from './AppSelectMenu.vue'
import ArmorComparisonViewport from './version-diff/ArmorComparisonViewport.vue'

// Summary and detail fixtures describe the explicit stable pair.
async function openAt(query = { from: PAIR.from.dataset, to: PAIR.to.dataset }) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/', component: AgentVersionDiff }],
  })
  await router.push({ path: '/', query: { view: 'agent-version-diff', ...query } })
  await router.isReady()
  const wrapper = mount(AgentVersionDiff, {
    global: {
      plugins: [router],
      stubs: { ArmorComparisonViewport: true },
      provide: { [DIALOG_INLINE_KEY]: true },
      mocks: { $t: key => key },
    },
  })
  await flushPromises()
  return { wrapper, router }
}

async function expand(details) {
  details.element.open = true
  await details.trigger('toggle')
  await flushPromises()
}

async function revealTank(wrapper, section = 'tanks', id = 3889) {
  const group = wrapper.get('#vd-section-' + section)
  if (!group.element.open) await expand(group)
  await expand(group.get(`[data-tank-id="${id}"] .vd-card-disclosure`))
}

beforeEach(() => {
  mocks.loadVersionDiffCatalog.mockClear()
  mocks.fetchPairSummary.mockClear()
  mocks.fetchTankDiff.mockClear()
  mocks.fetchMapDiff.mockClear()
  mocks.navigateToDataset.mockClear()
  mocks.state.value = { status: 'ready', versions: VERSIONS, defaultId: '11.22.0', error: null }
  vi.stubGlobal('fetch', vi.fn(async (url) => ({
    ok: true,
    json: async () => VERSIONS.find(version => String(url).includes(`/v/${version.id}/`)),
  })))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('AgentVersionDiff', () => {
  it('defaults to mainline → supertest and writes the same direction to the URL', async () => {
    const { wrapper, router } = await openAt({})
    expect(wrapper.get('#vd-from-value').text()).toBe('11.22.0')
    expect(wrapper.get('#vd-to-value').text()).toBe('Preview')
    expect(router.currentRoute.value.query).toMatchObject({ from: '11.22.0', to: '11.4.0.138-r5' })
    expect(mocks.fetchPairSummary.mock.calls[0][0].path).toBe('11.22.0/20261126-mechanics1/11.4.0.138-r5/t11r3')
  })

  it('shows stat changes and uses the encyclopedia identity on new vehicles', async () => {
    const { wrapper } = await openAt()
    await expand(wrapper.get('#vd-section-added'))
    await expand(wrapper.get('#vd-section-added .vd-card-disclosure'))
    await revealTank(wrapper)
    expect(wrapper.get('.vd-title').text()).toContain('11.22.0')
    expect(wrapper.get('#vd-from-value').text()).toBe('11.21.0_1')
    expect(wrapper.get('#vd-to-value').text()).toBe('11.22.0')
    expect(wrapper.get('#vd-section-added').text()).toContain('TBT')
    expect(wrapper.get('#vd-section-added').text()).toContain('2050')
    expect(wrapper.find('#vd-section-removed').exists()).toBe(false)
    expect(wrapper.get('.vd-comparison').text()).toContain('1100')
    expect(wrapper.get('.vd-comparison .tp-param-delta[aria-label="+100"]').classes()).toContain('is-good')
    expect(wrapper.get('#vd-section-added .tp-card-name').text()).toBe('TBT')
    const image = wrapper.get('#vd-section-added .tp-media > img')
    expect(image.attributes('src')).toContain('/v/11.22.0/tank_images/23681.webp')
    expect(image.attributes('style')).toContain('scale(')
    // 金币/收藏身份与百科同一套配色（车名颜色 + 卡片底色）。
    expect(wrapper.get('#vd-section-added .vd-identity').classes()).toContain('is-premium')
    expect(wrapper.get('#vd-section-added .vd-stats').text()).toContain('agentTanks.units.MILLIMETER')
    expect(wrapper.get('#vd-section-added').text()).toContain('1875')
    expect(wrapper.get('.vd-disclosure:last-child').element.open).toBe(false)
    expect(wrapper.get('#vd-section-tanks [data-tank-id="4385"]').text()).toContain('T32')
    expect(mocks.fetchTankDiff).toHaveBeenCalledWith(PAIR, 3889)
    expect(mocks.fetchTankDiff).not.toHaveBeenCalledWith(PAIR, 4449)
    expect(mocks.fetchMapDiff).not.toHaveBeenCalled()
    expect(wrapper.find('.vd-warning').exists()).toBe(false)
  })

  it('shows per-tank Equalizer coefficient changes', async () => {
    const { wrapper } = await openAt()
    const section = wrapper.get('#vd-section-equalizer')
    await expand(section)
    expect(section.text()).toContain('WZ-132')
    expect(section.text()).toContain('versionDiff.equalizer.armor')
    expect(section.text()).toContain('3.64')
    expect(section.text()).toContain('3.1')
    expect(wrapper.get('.vd-synopsis').text()).toContain('versionDiff.summary.equalizerChanged 1')
  })

  it('两版系数一致（comparable=true 且空行）显示无变化，不隐藏也不误报缺表', async () => {
    mocks.fetchPairSummary.mockResolvedValueOnce({
      ...SUMMARY, equalizer: [], equalizerMeta: { ...SUMMARY.equalizerMeta, comparable: true },
    })
    const { wrapper } = await openAt()
    expect(wrapper.get('[data-testid="vd-equalizer-unchanged"]').text()).toBe('versionDiff.equalizer.unchanged')
    expect(wrapper.find('[data-testid="vd-equalizer-incomparable"]').exists()).toBe(false)
  })

  it('缺一侧并驾齐驱表（comparable=false 且空行）显示无法比较', async () => {
    mocks.fetchPairSummary.mockResolvedValueOnce({
      ...SUMMARY, equalizer: [], equalizerMeta: { ...SUMMARY.equalizerMeta, comparable: false },
    })
    const { wrapper } = await openAt()
    expect(wrapper.get('[data-testid="vd-equalizer-incomparable"]').text()).toBe('versionDiff.equalizer.incomparable')
    expect(wrapper.find('[data-testid="vd-equalizer-unchanged"]').exists()).toBe(false)
  })

  it('旧 summary 无 equalizerMeta 且空行时保持不显示该区（不当无变化）', async () => {
    const { equalizerMeta, ...legacy } = SUMMARY
    mocks.fetchPairSummary.mockResolvedValueOnce({ ...legacy, equalizer: [] })
    const { wrapper } = await openAt()
    expect(wrapper.find('#vd-section-equalizer').exists()).toBe(false)
  })

  it('shows only the comparison overview and mounts no per-tank cards or requests details at first', async () => {
    const { wrapper } = await openAt()
    for (const name of ['added', 'armor', 'tanks']) {
      const section = wrapper.get('#vd-section-' + name)
      expect(section.element.open).toBe(false)
      expect(section.find('.vd-card-disclosure').exists()).toBe(false)
      await expand(section)
      expect(section.findAll('.vd-card-disclosure').length).toBeGreaterThan(0)
      expect(section.find('.vd-card-content').exists()).toBe(false)
    }
    expect(mocks.fetchTankDiff).not.toHaveBeenCalled()
    await revealTank(wrapper)
    expect(wrapper.get('.vd-comparison').text()).toContain('1100')
    expect(mocks.fetchTankDiff).toHaveBeenCalledExactlyOnceWith(PAIR, TANK_ROW.id)
  })

  it('shows the localized item change directly on a loadout-only tank', async () => {
    const change = { path: 'loadout.consumables.newAutoloader', category: 'loadout', old: null,
      new: { stem: 'newAutoloader', icon: 'reload', name_en: 'Shell Reload Boost', 'name_zh-Hans': '炮弹装填加速' } }
    const row = { ...TANK_ROW, categories: ['loadout'], chips: [change] }
    mocks.fetchPairSummary.mockResolvedValueOnce({ ...SUMMARY, tanks: [row] })
    mocks.fetchTankDiff.mockResolvedValueOnce({ ...TANK_DETAIL, changes: [change], configs: { configs: [] } })
    const { wrapper } = await openAt()
    await revealTank(wrapper)
    const section = wrapper.get('#vd-section-tanks')
    expect(section.get('.vd-comparison').text()).toContain('炮弹装填加速')
    expect(section.get('.vd-item-icon').attributes('src')).toContain('reload.webp')
    const itemRow = section.get('.vd-item-icon').element.closest('dt').parentElement
    expect(itemRow.textContent).toContain('versionDiff.loadoutAdded')
    expect(itemRow.querySelector('.vd-reading-arrow')).toBeNull()
    expect(section.find('.vd-tank-detail-action').exists()).toBe(false)
  })

  it('keeps battlefield changes on the vehicle and lists appearance changes by family', async () => {
    const second = { ...MODEL_ONLY, id: 9089, name: 'Škoda T 56' }
    const item = (id, field, status, affectedVehicles, metadata) => ({
      id, field, status, affectedVehicles, item: { stem: id, ...metadata },
    })
    const gunHealth = { ...TANK_ROW, gun: '85 mm test gun', old: 180, new: 200 }
    mocks.fetchPairSummary.mockResolvedValueOnce({
      ...SUMMARY, tanks: [TANK_ROW], gunHealth: [gunHealth],
      appearanceTanks: { [TANK_ROW.id]: TANK_ROW, [second.id]: second },
      itemChanges: {
        camouflageAppearance: [
          item('new_camo', '', 'added', ['3889'], { name_zh: '坦克专属涂装' }),
          item('other_preview', 'previews', 'changed', ['9089'], { name_zh: '其他车的预览' }),
        ],
        attachments: [{
          ...item('old_attachment', 'vehicles', 'changed', ['3889'], { name_zh: '测试挂件' }),
          vehicles: { added: [], removed: [{ id: '3889', name: TANK_ROW.name }] },
        }],
        garages: [item('festive_garage', '', 'added', [], { name_zh: '节日车库', kind: ['garage'], icon: 'garage/ny_2027/preview.webp' })],
      },
    })
    mocks.fetchTankDiff.mockResolvedValueOnce({
      ...TANK_DETAIL,
      changes: [
        ...TANK_DETAIL.changes,
        { path: 'research.gun:t/85 mm test gun:8.stats.maxHealth', old: 180, new: 200, category: 'survivability' },
        { path: 'loadout.consumables.boost', old: null, new: { name_en: 'Reload Boost' }, category: 'loadout' },
        { path: 'loadout.devices.scope', old: { name_en: 'Test Scope' }, new: null, category: 'loadout' },
      ],
    })
    const { wrapper } = await openAt()
    await revealTank(wrapper)
    await expand(wrapper.get('#vd-section-armor'))
    await expand(wrapper.get('#vd-section-appearance'))
    // 装甲改动独立成区，参数区内仍保留同一台车的非装甲字段。
    expect(wrapper.findAll('article[data-tank-id="3889"]')).toHaveLength(2)
    const card = wrapper.get('#vd-section-tanks [data-tank-id="3889"]')
    for (const text of ['1100', '85 mm test gun', '180', '200',
      'Reload Boost', 'Test Scope', 'versionDiff.loadoutRemoved']) {
      expect(card.text()).toContain(text)
    }
    expect(wrapper.get('#vd-section-armor [data-tank-id="3889"]').find('.vd-armor-changes').exists()).toBe(false)
    expect(card.text()).not.toContain('坦克专属涂装')
    expect(card.text()).not.toContain('测试挂件')
    expect(wrapper.find('[data-tank-id="9089"]').exists()).toBe(false)
    expect(wrapper.get('[data-appearance-family="camouflage"]').text()).toContain('其他车的预览')
    expect(wrapper.get('[data-appearance-family="attachments"]').text()).toContain('versionDiff.appearanceList.lost')
    expect(wrapper.get('#vd-section-appearance').text()).toContain('节日车库')
    const garage = wrapper.get('#vd-section-appearance .vd-garage-thumbnail')
    expect(garage.attributes('src')).toBe('https://assets.test/v/11.22.0/garage/ny_2027/preview.webp')
    expect(garage.attributes('width')).toBe('480')
    expect(wrapper.get('[data-appearance-family="camouflage"]').text()).toContain('坦克专属涂装')
  })

  it('lists one universal camouflage change without creating a card for each eligible vehicle', async () => {
    const ids = Array.from({ length: 593 }, (_, index) => String(1000 + index))
    mocks.fetchPairSummary.mockResolvedValueOnce({
      tanks: [],
      appearanceTanks: Object.fromEntries(ids.map(id => [id, { id: Number(id), name: id, tier: 8 }])),
      itemChanges: {
        camouflageAppearance: [{
          id: 'arctic_drift', field: '', status: 'added', affectedVehicles: ids,
          item: { name_zh: '北极漂移', kind: ['winter'] },
        }],
      },
      counts: { items: { files: { camouflageAppearance: { added: 1 } } } },
    })
    const { wrapper } = await openAt()
    await expand(wrapper.get('#vd-section-appearance'))
    expect(wrapper.find('#vd-section-tanks').exists()).toBe(false)
    const camouflage = wrapper.get('[data-appearance-family="camouflage"]')
    expect(camouflage.findAll('.vd-cosmetic-entry')).toHaveLength(1)
    expect(camouflage.text()).toContain('北极漂移')
    expect(camouflage.text()).toContain('versionDiff.appearanceList.vehicleCount:{"count":593}')
    expect(wrapper.get('.vd-synopsis').text()).toBe('versionDiff.vehicleCard.globalAppearance 1')
    expect(wrapper.find('.vd-data-body').exists()).toBe(false)
  })

  it('shows catalog field values and filter changes alongside the item image', async () => {
    const item = { stem: 'newAutoloader', icon: 'reload', 'name_zh-Hans': '炮弹装填加速' }
    mocks.fetchPairSummary.mockResolvedValueOnce({ ...SUMMARY, itemChanges: { consumables: [
      { id: '29', field: 'filter.include', status: 'changed', item,
        vehicles: { added: [{ id: 'france:Alby', name: 'Lorraine 120 Alby' }], removed: [] } },
      { id: '29', field: 'script.params.cooldown', status: 'changed', item, old: 75, new: 65 },
    ] } })
    const { wrapper } = await openAt()
    await expand(wrapper.get('#vd-section-data'))
    const items = wrapper.get('.vd-item-changes')
    expect(items.text()).toContain('Lorraine 120 Alby')
    expect(items.text()).toContain('75→65')
    expect(items.get('.vd-item-icon').attributes('src')).toContain('reload.webp')
  })

  it('marks appearance categories without a baseline and lists camouflage resource changes', async () => {
    mocks.fetchPairSummary.mockResolvedValueOnce({
      ...SUMMARY,
      appearanceAvailability: {
        attachments: { from: true, to: true },
        camouflageAppearance: { from: true, to: false },
        garages: { from: true, to: true },
      },
      appearanceResources: {
        camouflageAppearance: {
          patterns: { added: ['ussr/ussr_s_02'], removed: [], changed: ['ussr/ussr_s_01'] },
          masks: { added: [], removed: [], changed: [] },
        },
      },
    })
    const { wrapper } = await openAt()
    await expand(wrapper.get('#vd-section-appearance'))
    const block = wrapper.get('.vd-appearance')
    expect(block.text()).toContain('versionDiff.items.appearanceBaselineMissing')
    expect(block.text()).toContain('"kind":"camouflageAppearance"')
    expect(block.text()).toContain('"side":"versionDiff.items.baselineTo"')
    expect(block.text()).toContain('versionDiff.items.resourceTables.patterns')
    expect(block.text()).toContain('+1 / −0 / ~1')
    expect(block.text()).not.toContain('versionDiff.items.resourceTables.masks')
  })

  it('restores the pair from from/to query keys', async () => {
    const { router } = await openAt({ from: '11.21.0_1', to: '11.22.0' })
    expect(router.currentRoute.value.query).toEqual({
      view: 'agent-version-diff', from: '11.21.0_1', to: '11.22.0',
    })
    expect(mocks.fetchPairSummary).toHaveBeenCalledWith(PAIR)
  })

  it('loads a non-adjacent preview and swaps the request direction immediately', async () => {
    const { wrapper, router } = await openAt()
    expect(wrapper.find('.vd-compare-versions').exists()).toBe(false)
    wrapper.findAllComponents(AppSelectMenu)[0].vm.$emit('update:modelValue', '11.4.0.138-r5')
    await flushPromises()
    expect(router.currentRoute.value.query).toMatchObject({ from: '11.4.0.138-r5', to: '11.22.0' })
    expect(mocks.fetchPairSummary).toHaveBeenLastCalledWith(expect.objectContaining({
      path: '11.4.0.138-r5/t11r3/11.22.0/20261126-mechanics1',
    }))
    await wrapper.get('.vd-swap-versions').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query).toMatchObject({ from: '11.22.0', to: '11.4.0.138-r5' })
    expect(mocks.fetchPairSummary).toHaveBeenLastCalledWith(expect.objectContaining({
      path: '11.22.0/20261126-mechanics1/11.4.0.138-r5/t11r3',
    }))
  })

  it('keeps the latest selection when two swaps happen before the URL updates', async () => {
    const { wrapper, router } = await openAt()
    const swap = wrapper.get('.vd-swap-versions').element
    swap.click()
    swap.click()
    await flushPromises()
    expect(router.currentRoute.value.query).toMatchObject({ from: PAIR.from.dataset, to: PAIR.to.dataset })
    expect(wrapper.get('#vd-to-value').text()).toBe(PAIR.to.label)
  })

  it('keeps the new pair detail after an old opened card finishes late', async () => {
    let finishOld
    let finishNew
    mocks.fetchTankDiff.mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve }))
    mocks.fetchTankDiff.mockImplementationOnce(() => new Promise(resolve => { finishNew = resolve }))
    const { wrapper } = await openAt()
    await revealTank(wrapper)
    expect(finishOld).toBeTypeOf('function')
    await wrapper.get('.vd-swap-versions').trigger('click')
    await flushPromises()
    await revealTank(wrapper)
    expect(finishNew).toBeTypeOf('function')
    finishNew(TANK_DETAIL)
    await flushPromises()
    expect(wrapper.get('.vd-comparison').text()).toContain('1100')
    finishOld({ ...TANK_DETAIL, changes: [{ path: 'hp', category: 'survivability', old: 1, new: 9876 }] })
    await flushPromises()
    expect(wrapper.get('.vd-comparison').text()).toContain('1100')
    expect(wrapper.get('.vd-comparison').text()).not.toContain('9876')
  })

  it('includes presentation-only maps in the map list and count', async () => {
    mocks.fetchPairSummary.mockImplementationOnce(async () => ({
      ...SUMMARY,
      mapsPresentationOnly: [{
        mapId: 9, key: 'himmelsdorf', display: 'Himmelsdorf', detail: 'maps/9.json',
      }],
    }))
    const { wrapper } = await openAt()
    const maps = wrapper.get('#vd-section-maps')
    expect(maps.element.open).toBe(false)
    expect(maps.text()).toContain('Himmelsdorf')
    expect(wrapper.get('.vd-synopsis').text()).toContain('versionDiff.summary.mapsChanged 2')
  })

  it('shows research-only vehicles inline and keeps catalog counts in the secondary section', async () => {
    const { wrapper } = await openAt()
    await expand(wrapper.get('#vd-section-tanks'))
    await expand(wrapper.get('#vd-section-data'))
    expect(wrapper.get('#vd-section-tanks').text()).toContain('IS-2 Pravda SP')
    expect(wrapper.get('.vd-data-body').text()).not.toContain('IS-2 Pravda SP')
    expect(wrapper.get('.vd-data-body').text()).toContain('versionDiff.log.changedFields')
    expect(wrapper.get('#vd-section-maps').element.open).toBe(false)
  })

  it('keeps multiple armor previews open and restores them after pagination or filtering', async () => {
    const tanks = Array.from({ length: 29 }, (_, i) => ({ ...TANK_ROW, name: 'Test ' + i, id: i + 1 }))
    mocks.fetchPairSummary.mockResolvedValueOnce({
      ...SUMMARY, modelOnly: [],
      tanks: [...tanks, ...tanks.map(row => ({ ...row, id: row.id + 100, status: 'added' }))],
    })
    const { wrapper } = await openAt()
    const section = wrapper.get('#vd-section-armor')
    const stats = wrapper.get('#vd-section-tanks')
    await expand(section)
    await expand(stats)
    await expand(wrapper.get('#vd-section-added'))
    expect(wrapper.findAll('.vd-lineup-card')).toHaveLength(12)
    expect(section.get('summary small').text()).toBe('29')
    expect(section.findAll('.vd-armor-preview')).toHaveLength(12)
    expect(stats.findAll('.vd-vehicle')).toHaveLength(12)
    expect(wrapper.findComponent(ArmorComparisonViewport).exists()).toBe(false)
    const cards = section.findAll('.vd-card-disclosure')
    await expand(cards[0])
    await expand(cards[1])
    expect(cards[0].element.open).toBe(true)
    expect(cards[1].element.open).toBe(true)
    expect(section.findAllComponents(ArmorComparisonViewport).map(preview => preview.props('tankId'))).toEqual([1, 2])
    cards[0].element.open = false
    await cards[0].trigger('toggle')
    expect(cards[1].element.open).toBe(true)
    expect(section.getComponent(ArmorComparisonViewport).props('tankId')).toBe(2)
    const buttons = section.findAll('.vd-pages button')
    expect(buttons[0].element.disabled).toBe(true)
    const ids = () => section.findAll('.vd-armor-preview').map(card => Number(card.attributes('data-tank-id')))
    const all = ids()
    await buttons[1].trigger('click')
    expect(section.findComponent(ArmorComparisonViewport).exists()).toBe(false)
    all.push(...ids())
    await buttons[1].trigger('click')
    all.push(...ids())
    expect(buttons[1].element.disabled).toBe(true)
    expect(all).toEqual(tanks.map(row => row.id))
    expect(stats.findAll('.vd-pages button')[0].element.disabled).toBe(true)
    await buttons[0].trigger('click')
    await buttons[0].trigger('click')
    expect(section.findAllComponents(ArmorComparisonViewport).map(preview => preview.props('tankId'))).toEqual([2])
    await expand(section.get('.vd-card-disclosure'))
    expect(section.findAllComponents(ArmorComparisonViewport).map(preview => preview.props('tankId'))).toEqual([1, 2])
    await buttons[1].trigger('click')
    const search = section.get('input[type="search"]')
    await search.setValue('TEST 28')
    expect(ids()).toEqual([29])
    await expand(section.get('.vd-card-disclosure'))
    expect(section.getComponent(ArmorComparisonViewport).props('tankId')).toBe(29)
    await search.setValue('unknown')
    expect(section.findComponent(ArmorComparisonViewport).exists()).toBe(false)
    expect(ids()).toEqual([])
    await search.setValue('')
    expect(ids()).toEqual(all.slice(0, 12))
    expect(section.findAllComponents(ArmorComparisonViewport).map(preview => preview.props('tankId'))).toEqual([1, 2])
    await buttons[1].trigger('click')
    await buttons[1].trigger('click')
    expect(section.getComponent(ArmorComparisonViewport).props('tankId')).toBe(29)
    wrapper.unmount()
  })

  it('opens an armor preview without the numeric change rows', async () => {
    const { wrapper } = await openAt()
    await revealTank(wrapper, 'armor')
    const section = wrapper.get('#vd-section-armor')
    expect(section.get('[data-tank-id="3889"] .vd-card-disclosure').element.open).toBe(true)
    expect(section.find('.vd-armor-changes').exists()).toBe(false)
    expect(section.find('.vd-armor-list').exists()).toBe(false)
    const viewport = wrapper.getComponent(ArmorComparisonViewport)
    expect(viewport.props()).toMatchObject({ tankId: 3889, pair: PAIR, verification: 'verified' })
    await expect(viewport.props('loadDetail')()).resolves.toEqual(TANK_DETAIL)
    expect(mocks.fetchTankDiff.mock.calls.filter(([, id]) => id === TANK_ROW.id)).toHaveLength(1)
  })

  it('shows changing encyclopedia fields directly and omits raw research and action buttons', async () => {
    mocks.fetchTankDiff.mockResolvedValueOnce({
      ...TANK_DETAIL,
      research: {
        ...TANK_DETAIL.research,
        changes: [
          { path: 'tags', category: 'research', old: ['testTank'], new: ['collectible'] },
          { path: 'invisibility.moving', category: 'research', old: 0.146, new: 0.28 },
          { path: 'invisibility.still', category: 'research', old: 0.15, new: 0.29 },
        ],
      },
    })
    const { wrapper } = await openAt()
    await revealTank(wrapper)
    const card = wrapper.get('#vd-section-tanks [data-tank-id="3889"]')
    const rows = card.findAll('.vd-card-content > .vd-stat-group .vd-comparison > div')
    const values = rows.map(row => [row.find('.vd-reading-before').text(), row.find('.tp-param-value strong, strong.tp-param-value').text()])
    expect(values).toContainEqual(['14.6', '28'])
    expect(values).toContainEqual(['15', '29'])
    expect(card.text()).not.toContain('testTank')
    expect(card.find('.vd-vehicle-research').exists()).toBe(false)
    expect(card.find('.vd-tank-detail-action, .vd-armor-action').exists()).toBe(false)
    expect(wrapper.find('#vd-section-added .vd-lineup-action').exists()).toBe(false)
    expect(mocks.navigateToDataset).not.toHaveBeenCalled()
  })

  it('keeps vehicles whose only change is research module add/remove and lists them on the card', async () => {
    const row = { ...TANK_ROW, categories: ['research'], chips: [] }
    mocks.fetchPairSummary.mockResolvedValueOnce({ ...SUMMARY, tanks: [row], modelOnly: [] })
    mocks.fetchTankDiff.mockResolvedValueOnce({
      changes: [],
      configs: { configs: [] },
      research: {
        changes: [{ path: 'tags', category: 'research', old: ['testTank'], new: ['collectible'] }],
        modulesAdded: ['gun:Turret_1/85 mm Zi-S-53:5'],
        modulesRemoved: ['turret:Turret_1:4'],
      },
    })
    const { wrapper } = await openAt()
    await revealTank(wrapper)
    // 详情加载后卡片不能因为缺少百科参数行而消失。
    const card = wrapper.get('#vd-section-tanks [data-tank-id="3889"]')
    expect(card.findAll('.vd-comparison > div')).toHaveLength(2)
    expect(card.text()).toContain('versionDiff.tank.moduleAdded')
    expect(card.text()).toContain('gun 85 mm Zi-S-53 (L5)')
    expect(card.text()).toContain('versionDiff.tank.moduleRemoved')
    expect(card.text()).toContain('turret Turret_1 (L4)')
    expect(card.text()).not.toContain('testTank')
  })

  it('keeps vehicles whose only change is a new turret/gun combination', async () => {
    const row = { ...TANK_ROW, categories: ['firepower'], chips: [] }
    mocks.fetchPairSummary.mockResolvedValueOnce({ ...SUMMARY, tanks: [row], modelOnly: [] })
    mocks.fetchTankDiff.mockResolvedValueOnce({
      changes: [],
      configs: {
        configs: [],
        added: [{ turret: 'Turret_2', turretLocal: 95, gun: '90 mm gun', gunLocal: 107 }],
        removed: [{ turret: 'Turret_1', turretLocal: 94, gun: '75 mm gun', gunLocal: 106 }],
      },
      research: { changes: [], modulesAdded: [], modulesRemoved: [] },
    })
    const { wrapper } = await openAt()
    await revealTank(wrapper)
    const card = wrapper.get('#vd-section-tanks [data-tank-id="3889"]')
    expect(card.findAll('.vd-comparison > div')).toHaveLength(2)
    expect(card.text()).toContain('versionDiff.tank.configAdded')
    expect(card.text()).toContain('Turret_2 · 90 mm gun')
    expect(card.text()).toContain('versionDiff.tank.configRemoved')
    expect(card.text()).toContain('Turret_1 · 75 mm gun')
  })

  it('keeps gameplay research fields that have no encyclopedia mapping', async () => {
    const row = { ...TANK_ROW, categories: ['research'], chips: [] }
    mocks.fetchPairSummary.mockResolvedValueOnce({ ...SUMMARY, tanks: [row], modelOnly: [] })
    mocks.fetchTankDiff.mockResolvedValueOnce({
      changes: [],
      configs: { configs: [] },
      research: {
        changes: [
          { path: 'gun:Turret_1/85 mm:5.stats.dispersionFactors.afterShot', category: 'research', old: 1.2, new: 1.1 },
          { path: 'module:chassis/T-34:4.stats.terrainResistance', category: 'research', old: [1.1], new: [1.0] },
          { path: 'gun:Turret_1/85 mm:5.unlocks', category: 'research', old: [], new: ['unlock-x'] },
        ],
        modulesAdded: [],
        modulesRemoved: [],
      },
    })
    const { wrapper } = await openAt()
    await revealTank(wrapper)
    const card = wrapper.get('#vd-section-tanks [data-tank-id="3889"]')
    expect(card.findAll('.vd-comparison > div')).toHaveLength(2)
    expect(card.text()).toContain('dispersionFactors.afterShot')
    expect(card.text()).toContain('terrainResistance')
    expect(card.text()).not.toContain('unlock-x')
  })

  it('shows every parameter row once the selected card is opened', async () => {
    mocks.fetchTankDiff.mockResolvedValueOnce({
      ...TANK_DETAIL,
      research: {
        ...TANK_DETAIL.research,
        changes: [
          { path: 'invisibility.moving', category: 'research', old: 0.146, new: 0.28 },
          { path: 'invisibility.still', category: 'research', old: 0.15, new: 0.29 },
          { path: 'speedLimits.forward', category: 'research', old: 40, new: 45 },
          { path: 'speedLimits.backward', category: 'research', old: 14, new: 16 },
        ],
      },
    })
    const { wrapper } = await openAt()
    await revealTank(wrapper)
    const card = wrapper.get('#vd-section-tanks [data-tank-id="3889"]')
    expect(card.get('.vd-card-disclosure').element.open).toBe(true)
    expect(card.findAll('.vd-card-content > .vd-stat-group .vd-comparison > div')).toHaveLength(6)
    expect(card.find('.vd-more-parameters').exists()).toBe(false)
  })

  it('sorts vehicles with only model changes after parameter changes', async () => {
    const modelOnly = { ...MODEL_ONLY, id: 9999, name: 'Model Only', tier: 10 }
    const bboxOnly = { ...TANK_ROW, id: 113, name: 'Vindicator UM', tier: 10, categories: ['geometry'],
      parameterContent: 'model', modelChanged: true, chips: [{ path: 'collision_boxes', old: 'changed', new: 'changed' }] }
    mocks.fetchPairSummary.mockResolvedValueOnce({ ...SUMMARY, tanks: [bboxOnly, TANK_ROW], modelOnly: [modelOnly] })
    const { wrapper } = await openAt()
    await expand(wrapper.get('#vd-section-tanks'))
    expect(wrapper.get('#vd-section-armor').exists()).toBe(true)
    const order = wrapper.findAll('#vd-section-tanks [data-tank-id]').map(card => card.attributes('data-tank-id'))
    expect(order).toEqual(['3889', '9999', '113'])
    const model = wrapper.get('#vd-section-tanks [data-tank-id="113"]')
    expect(model.get('.vd-card-topics').text()).toBe('versionDiff.vehicleCard.model')
    expect(model.find('details').exists()).toBe(false)
    expect(model.text()).not.toContain('collision_boxes')
  })

  it('counts one-sided exports in the data section without restoring empty cards or stale topics', async () => {
    const missing = { ...RESEARCH_ONLY, parameterContent: 'none' }
    const mixed = { ...TANK_ROW, categories: ['survivability', 'geometry', 'firepower'], parameterCategories: ['firepower'] }
    mocks.fetchPairSummary.mockResolvedValueOnce({
      ...SUMMARY, tanks: [missing, mixed], modelOnly: [],
      gunHealth: [{ ...missing, old: 90, new: null }, { ...mixed, old: null, new: 180 }],
    })
    const { wrapper } = await openAt()
    await expand(wrapper.get('#vd-section-tanks'))
    await expand(wrapper.get('#vd-section-data'))
    expect(wrapper.findAll('#vd-section-tanks [data-tank-id]').map(card => card.attributes('data-tank-id'))).toEqual(['3889'])
    expect(wrapper.get('.vd-data-body').text()).toContain('versionDiff.fields.missingGunHealth:{"count":2}')
    expect(wrapper.get('#vd-section-tanks .vd-card-topics').text()).toBe('versionDiff.categories.firepower · versionDiff.vehicleCard.model')
  })

  it('keeps raw research-only records out of the visible tank list', async () => {
    const row = { ...RESEARCH_ONLY, parameterContent: 'none' }
    mocks.fetchPairSummary.mockResolvedValueOnce({ ...SUMMARY, tanks: [row], modelOnly: [] })
    const { wrapper } = await openAt()
    expect(wrapper.find('#vd-section-tanks').exists()).toBe(false)
    expect(mocks.fetchTankDiff).not.toHaveBeenCalled()
  })

  it('shows only the armor preview in the armor section, not the numeric change rows', async () => {
    const { wrapper } = await openAt()
    await revealTank(wrapper, 'armor')
    const section = wrapper.get('#vd-section-armor')
    expect(section.text()).not.toContain('versionDiff.armor.directions')
    expect(section.find('.vd-armor-changes').exists()).toBe(false)
    expect(section.find('.vd-armor-list').exists()).toBe(false)
    expect(section.findComponent(ArmorComparisonViewport).exists()).toBe(true)
    expect(mocks.fetchTankDiff).not.toHaveBeenCalled()
  })

  it('hides map version actions until the side identities are loaded', async () => {
    let release
    mocks.fetchMapDiff.mockImplementationOnce(() => new Promise((resolve) => { release = resolve }))
    const { wrapper } = await openAt()
    const row = wrapper.findAll('.vd-map-row').find(item => item.text().includes('Rockfield'))
    await row.trigger('click')
    await flushPromises()
    // 详情未到时 openMapVersion 只能回退到 summary 的单侧 key，目标可能错版：先不提供入口。
    expect(wrapper.text()).not.toContain('versionDiff.map.openOld')
    release(MAP_DETAIL)
    await flushPromises()
    expect(wrapper.text()).toContain('versionDiff.map.openOld')
    expect(wrapper.text()).toContain('versionDiff.map.openNew')
  })

  it('opens the map dialog and fetches the map detail', async () => {
    const { wrapper } = await openAt()
    const row = wrapper.findAll('.vd-map-row').find(item => item.text().includes('Rockfield'))
    await row.trigger('click')
    await flushPromises()
    expect(mocks.fetchMapDiff).toHaveBeenCalledWith(PAIR, 1)
    expect(wrapper.text()).toContain('versionDiff.map.title')
    expect(wrapper.get('.vd-map').text()).toContain('versionDiff.map.instancesUnchanged')
  })
})
