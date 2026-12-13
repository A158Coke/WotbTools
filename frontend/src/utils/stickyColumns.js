import { computed, ref, watch, onMounted, onBeforeUnmount, nextTick, toValue } from 'vue'
import { BREAKPOINT_MEDIUM } from '../shared/breakpoints.js'


const nextFrame = typeof requestAnimationFrame === 'function'
  ? (cb) => requestAnimationFrame(cb)
  : (cb) => setTimeout(cb, 0)
const cancelFrame = typeof cancelAnimationFrame === 'function'
  ? (id) => cancelAnimationFrame(id)
  : (id) => clearTimeout(id)

const MEDIUM_UP_QUERY = `(min-width: ${BREAKPOINT_MEDIUM}px)`

function readCompactViewport() {
  if (typeof window === 'undefined') return false
  if (typeof window.matchMedia === 'function') {
    return !window.matchMedia(MEDIUM_UP_QUERY).matches
  }
  return window.innerWidth > 0 && window.innerWidth < BREAKPOINT_MEDIUM
}

export function useStickyColumns({ enabled, active, watchCols, singleColumn }) {
  const headerRefs = ref({})
  const stickyLeft = ref({ nickname: 0, league_rating: null })
  const compactViewport = ref(readCompactViewport())
  const isSingleSticky = computed(() =>
    singleColumn !== undefined ? !!toValue(singleColumn) : compactViewport.value)

  let raf = 0
  let observer = null
  let mediaQuery = null

  function disconnect() {
    if (observer) {
      observer.disconnect()
      observer = null
    }
  }

  function connect() {
    disconnect()
    const el = headerRefs.value.nickname
    if (!enabled.value || isSingleSticky.value || !el || typeof ResizeObserver === 'undefined') return
    observer = new ResizeObserver(() => schedule())
    observer.observe(el)
  }

  function nicknameWidth() {
    const el = headerRefs.value.nickname
    if (!el) return 0
    const width = el.getBoundingClientRect().width
    return (Number.isFinite(width) && width > 0) ? width : 0
  }

  function schedule() {
    if (!enabled.value || !active.value || isSingleSticky.value) return
    nextTick(() => {
      cancelFrame(raf)
      raf = nextFrame(() => {
        if (isSingleSticky.value) return
        const width = nicknameWidth()
        if (width <= 0) return
        stickyLeft.value = { nickname: 0, league_rating: width }
      })
    })
  }

  function syncViewport() {
    compactViewport.value = mediaQuery ? !mediaQuery.matches : readCompactViewport()
    if (!isSingleSticky.value) schedule()
  }

  watch(headerRefs, () => connect(), { deep: true })
  watch(enabled, () => { connect(); schedule() })
  watch(active, (v) => { if (v) schedule() })
  watch(isSingleSticky, (single) => {
    if (single) disconnect()
    else {
      connect()
      schedule()
    }
  })
  if (watchCols) watch(watchCols, schedule, { deep: true })

  onMounted(() => {
    if (singleColumn === undefined && typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      mediaQuery = window.matchMedia(MEDIUM_UP_QUERY)
      compactViewport.value = !mediaQuery.matches
      mediaQuery.addEventListener?.('change', syncViewport)
    }
    connect()
    schedule()
    window.addEventListener('resize', syncViewport)
  })
  onBeforeUnmount(() => {
    disconnect()
    cancelFrame(raf)
    mediaQuery?.removeEventListener?.('change', syncViewport)
    window.removeEventListener('resize', syncViewport)
  })

  const isStickyCol = key => {
    if (!enabled.value) return false
    if (key === 'nickname') return true
    return !isSingleSticky.value && key === 'league_rating'
  }

  function colStyle(key) {
    if (!isStickyCol(key)) return {}
    if (key === 'nickname') return { left: '0px' }
    const v = stickyLeft.value[key]
    return v == null ? {} : { left: v + 'px' }
  }

  return { headerRefs, stickyLeft, isSingleSticky, isStickyCol, colStyle, schedule }
}
