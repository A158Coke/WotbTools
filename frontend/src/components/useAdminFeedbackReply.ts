import { computed, ref } from 'vue'
import { createAdminFeedbackReply } from '../api/site-feedback.js'
import { newIdempotencyKey } from '../shared/idempotencyKey.js'

type ReplyDeps = {
  /** 功能可用性（fail-closed：不可用时不得发起 POST）。 */
  canUse: () => boolean
  isAlive: () => boolean
  activeId: () => string | null
  /** 抽屉实例代次：关闭/重开同一条也算新实例。 */
  dialogToken: () => number
  /** 发送操作的请求作用域：断网/账号切换由上层统一作废并登记恢复。 */
  sendScope: {
    begin: (key: string) => number
    settle: (key: string, token: number) => void
    isCurrent: (key: string, token: number) => boolean
    cancel: (key: string) => void
  }
  refreshThread: (id: string) => Promise<unknown>
  reconcileRow: (id: string) => Promise<void>
  errorText: (cause: unknown) => string
}

/** 管理员抽屉的回复输入/发送状态：账号、断网与抽屉实例切换都按代次作废旧续体。 */
export function useAdminFeedbackReply(deps: ReplyDeps) {
  const replyText = ref('')
  const sendingReply = ref(false)
  const replyError = ref('')
  /** 与契约/后端 UserText.isStorable 一致：按 Unicode 码点计数（emoji 不被算成两个）。 */
  const replyTooLong = computed(() => [...replyText.value].length > 4000)
  const replyBlank = computed(() => replyText.value.trim() === '')
  /** 当前草稿的幂等键：同文本重试复用，换文本/成功后重置。 */
  let replyAttempt: { text: string; key: string } | null = null

  /** 释放发送态；keepAttempt 保留幂等键，keepRecovery 表示作废来自上层不可用边沿。 */
  function releaseSlot(keepAttempt = false, keepRecovery = false): void {
    sendingReply.value = false
    if (!keepAttempt) replyAttempt = null
    if (!keepRecovery) deps.sendScope.cancel('send')
  }
  function clearDraft(): void {
    replyText.value = ''
    replyError.value = ''
  }
  function reset(): void {
    releaseSlot()
    clearDraft()
  }

  async function sendReply(): Promise<void> {
    const targetId = deps.activeId()
    // 空白仅用于判定「是否为空」；提交保留原始文本（含首尾空白/缩进），与契约承诺和渲染一致
    if (!targetId || replyBlank.value || sendingReply.value || replyTooLong.value || !deps.canUse()) return
    sendingReply.value = true
    replyError.value = ''
    const dialogToken = deps.dialogToken()
    const token = deps.sendScope.begin('send')
    const text = replyText.value
    // 同一次发送的失败重试复用 key；换草稿内容才换 key。服务端按键幂等。
    const attempt = replyAttempt && replyAttempt.text === text
      ? replyAttempt
      : { text, key: newIdempotencyKey() }
    replyAttempt = attempt
    try {
      await createAdminFeedbackReply(targetId, text, attempt.key)
      if (!deps.isAlive() || deps.activeId() !== targetId || dialogToken !== deps.dialogToken()
          || !deps.sendScope.isCurrent('send', token)) {
        // 已切走/关闭/重开：不做本地 +1/REPLIED（可能覆盖更新的行数据），也不认领新抽屉的详情代次
        await deps.reconcileRow(targetId)
        return
      }
      // POST 已成功：先释放发送态，后续详情回读即使挂起也不影响继续回复
      sendingReply.value = false
      // 确认成功后丢弃旧幂等键：同一抽屉再发同样一句必须插入新回复而不是复用旧结果
      replyAttempt = null
      clearDraft()
      await deps.refreshThread(targetId)
    } catch (cause) {
      // 失败只在发起它的对话框实例仍有效时显示，避免把 A 的失败写进 B 或重开的 A
      if (deps.isAlive() && deps.activeId() === targetId && dialogToken === deps.dialogToken()
          && deps.sendScope.isCurrent('send', token)) {
        replyError.value = deps.errorText(cause)
      }
    } finally {
      // 只有仍持有发送所有权的请求才能解除发送态（后一次发送可能已开始）
      if (deps.sendScope.isCurrent('send', token)) sendingReply.value = false
      deps.sendScope.settle('send', token)
    }
  }

  return { replyText, sendingReply, replyError, replyTooLong, replyBlank, sendReply, releaseSlot, reset }
}