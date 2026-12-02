import { onBeforeUnmount, ref, watch, type Ref } from 'vue'

interface LoadingState {
  loading: boolean
  loadStage: string
}

export function useLoadingLongWait(store: LoadingState, active: Ref<boolean>) {
  const longWait = ref(false)
  let timer: ReturnType<typeof setTimeout> | undefined
  const pending = () => store.loading || store.loadStage === 'first-frame'
  const stop = () => {
    clearTimeout(timer)
    longWait.value = false
  }
  const schedule = () => {
    stop()
    if (active.value && pending()) timer = setTimeout(() => { longWait.value = true }, 10_000)
  }
  watch([active, pending], schedule, { immediate: true })
  onBeforeUnmount(stop)
  return longWait
}
