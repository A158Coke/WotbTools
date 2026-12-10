import { ref } from 'vue'
import { expect, it } from 'vitest'
import { useShotsPresenters } from './useShotsPresenters.js'

it('counts unattributed bursts as shots while excluding them from the hit rate', () => {
  const unknown = { index: 3, target_eid: null, quality: { hit_attribution_ambiguous: true } }
  const shots = ref([
    { index: 1, target_eid: 3, hit_flags: 0x10, is_author: true, damage: 40 },
    { index: 2, target_eid: null },
    unknown,
  ])
  const { shotSummary, summaryStats, resultBadge } = useShotsPresenters({
    shots, authorEid: ref(null), recorderTankName: ref(''), battleStartRaw: ref(0),
    shooter: ref('all'), selectedIndex: ref(null), props: { file: null }, t: key => key,
  })

  expect(shotSummary.value).toMatchObject({ total: 3, hits: 1, pens: 1, damage: 40, hitRate: 50 })
  expect(summaryStats.value.find(s => s.key === 'hit')).toMatchObject({ value: '50%', sub: '1/2' })
  expect(resultBadge(unknown)).toMatchObject({ text: 'agentShots.res_unattributed' })

  shots.value = [unknown]
  expect(summaryStats.value.find(s => s.key === 'hit')).toMatchObject({ value: '—', sub: '0/0' })
})
