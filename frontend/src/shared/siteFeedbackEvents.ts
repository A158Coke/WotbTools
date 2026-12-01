import { ref } from 'vue'

const createdSequence = ref(0)

/** 站点反馈创建成功：通知已挂载的历史列表重新读取（弹窗是全局的，列表在联系页常驻）。 */
export function notifySiteFeedbackCreated(): void {
  createdSequence.value += 1
}

export function useSiteFeedbackCreatedSequence() {
  return createdSequence
}