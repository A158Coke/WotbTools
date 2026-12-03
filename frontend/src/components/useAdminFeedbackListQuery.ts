import { ref, shallowRef } from 'vue'
import { usePageScrollScope } from '../composables/usePageScrollScope.js'

/** 两类反馈共用零起点页码和原因筛选；详情与写操作仍由各页持有。 */
export function useAdminFeedbackListQuery<R extends string>(
  id: string, reasons: readonly R[], clearResults: () => void, load: () => Promise<void>,
) {
  const scope = usePageScrollScope<{ page: number; reason: R | '' }>(id, {
    protected: true,
    accept: q => Number.isSafeInteger(q.page) && q.page >= 0 && (q.reason === '' || reasons.includes(q.reason)),
  })
  const page = ref(scope.initial?.page ?? 0)
  const reason = shallowRef<R | ''>(scope.initial?.reason ?? '')
  function goPage(value: number) {
    page.value = value
    clearResults()
    void load()
  }
  return {
    page, reason,
    requestScroll: () => scope.request({ page: page.value, reason: reason.value }),
    filterChanged: () => goPage(0),
    removeReasonChip: () => { reason.value = ''; goPage(0) },
    move: (delta: number) => goPage(page.value + delta),
  }
}
