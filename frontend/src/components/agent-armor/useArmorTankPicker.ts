import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'

interface PickerViewer {
  canPick?: () => boolean
  selectTank?: (mode: string, id: unknown) => boolean
}

const PICKER_FOCUSABLE = 'button, input, select'

/**
 * 坦克选择器的打开/关闭、过滤条件与键盘可达性（Esc 关闭、Tab 焦点圈）。
 * viewer 是场景 owner，可能尚未创建，因此以 getter 形式注入。
 */
export function useArmorTankPicker(viewer: () => PickerViewer | null) {
  const pickerOpen = ref(false)
  const pickerMode = ref('target')
  const pickerFilters = ref<Record<string, string>>({ q: '', tier: '', nation: '', type: '', category: '', sort: 'name' })

  function closePicker(): void {
    if (!pickerOpen.value) return
    pickerOpen.value = false
    const id = pickerMode.value === 'shooter' ? 'shooter-select' : 'target-select'
    nextTick(() => document.getElementById(id)?.focus())
  }

  function openPicker(mode: string): void {
    if (!viewer()?.canPick?.()) return
    pickerMode.value = mode
    pickerOpen.value = true
  }

  function onPickerSelect(tank: { id: unknown }): void {
    if (viewer()?.selectTank?.(pickerMode.value, tank.id)) closePicker()
  }

  function setPickerFilters(filters: Record<string, string>): void {
    pickerFilters.value = filters
  }

  function onPickerKeydown(event: KeyboardEvent): void {
    if (!pickerOpen.value) return
    const layer = event.target instanceof Element ? event.target.closest('[role="dialog"]') : null
    if (layer && layer.id !== 'tank-picker') return
    if (event.key === 'Escape') { event.preventDefault(); closePicker(); return }
    if (event.key !== 'Tab') return
    const picker = document.getElementById('tank-picker')
    if (!picker) return
    const focusable = [...picker.querySelectorAll(PICKER_FOCUSABLE)].filter((el) => !(el as HTMLButtonElement).disabled)
    const first = focusable[0] as HTMLElement | undefined
    const last = focusable[focusable.length - 1] as HTMLElement | undefined
    if (!first) return
    if (event.shiftKey && (document.activeElement === first || !picker.contains(document.activeElement))) {
      event.preventDefault(); last?.focus()
    } else if (!event.shiftKey && (document.activeElement === last || !picker.contains(document.activeElement))) {
      event.preventDefault(); first?.focus()
    }
  }

  onMounted(() => window.addEventListener('keydown', onPickerKeydown))
  onBeforeUnmount(() => window.removeEventListener('keydown', onPickerKeydown))

  return { pickerOpen, pickerMode, pickerFilters, openPicker, closePicker, onPickerSelect, setPickerFilters }
}