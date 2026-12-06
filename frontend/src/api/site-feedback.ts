import type { components } from './generated/http-contract.js'
import { createSiteFeedbackResponseValidator, siteFeedbackUnreadCountValidator } from './generated/validators/core.js'
import { request } from './auth-request.js'
import { ApiError } from '../utils/http.js'

let siteFeedbackValidatorsPromise: Promise<typeof import('./generated/validators/site-feedback.js')> | null = null
type SiteFeedbackValidators = typeof import('./generated/validators/site-feedback.js')
function loadSiteFeedbackValidators() {
  if (!siteFeedbackValidatorsPromise) {
    siteFeedbackValidatorsPromise = import('./generated/validators/site-feedback.js').catch(error => {
      siteFeedbackValidatorsPromise = null
      throw error
    })
  }
  return siteFeedbackValidatorsPromise
}

async function validatedRequest<T>(
  url: string,
  pick: (validators: SiteFeedbackValidators) => (value: unknown) => boolean,
  options?: RequestInit,
): Promise<T> {
  const method = (options?.method ?? 'GET').toUpperCase()
  let value: unknown
  let validators: SiteFeedbackValidators
  if (method === 'GET' || method === 'HEAD') {
    ;[value, validators] = await Promise.all([request(url, options), loadSiteFeedbackValidators()])
  } else {
    // 写操作必须先确保校验器分包可用，避免服务端已落库但前端因分包加载失败误报提交失败。
    validators = await loadSiteFeedbackValidators()
    value = await request(url, options)
  }
  if (!pick(validators)(value)) throw new ApiError({ errorCode: 'INVALID_RESPONSE', retryable: false })
  return value as T
}

type Request = components['schemas']['CreateSiteFeedbackRequest']
type Created = components['schemas']['CreateSiteFeedbackResponse']
export type SiteFeedbackPage = components['schemas']['AdminSiteFeedbackPage']
export type SiteFeedbackDetail = components['schemas']['AdminSiteFeedbackDetail']
export type SiteFeedbackItem = components['schemas']['AdminSiteFeedbackListItem']
export type SiteFeedbackReason = components['schemas']['SiteFeedbackReason']
export type SiteFeedbackStatus = components['schemas']['SiteFeedbackStatus']
export type SiteFeedbackReply = components['schemas']['SiteFeedbackReply']
export type SiteFeedbackReplyAuthorRole = components['schemas']['SiteFeedbackReplyAuthorRole']
export type MySiteFeedbackPage = components['schemas']['MySiteFeedbackPage']
export type MySiteFeedbackItem = components['schemas']['MySiteFeedbackListItem']
export type MySiteFeedbackThread = components['schemas']['MySiteFeedbackThread']
export const siteFeedbackReasons: readonly SiteFeedbackReason[] = Object.freeze([
  'BUG', 'FEATURE_REQUEST', 'DATA_ERROR', 'USABILITY', 'OTHER',
])
export const siteFeedbackStatuses: readonly SiteFeedbackStatus[] = Object.freeze([
  'PENDING', 'REPLIED', 'FIXED', 'CLOSED',
])

export async function createSiteFeedback(body: Request): Promise<Created> {
  const value = await request('/api/site-feedback', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  if (!createSiteFeedbackResponseValidator(value)) throw new ApiError({ errorCode: 'INVALID_RESPONSE', retryable: false })
  return value as Created
}

// ---- 作者侧（自己的反馈与回复线程）----

export function listMyFeedback(page: number, beforeId?: string): Promise<MySiteFeedbackPage> {
  const params = new URLSearchParams({ page: String(page), size: '25' })
  // 稳定游标：只取比已加载最后一条更旧的反馈，插入/删除不会移动页边界
  if (beforeId !== undefined) params.set('beforeId', beforeId)
  return validatedRequest(`/api/users/site-feedback?${params}`, v => v.mySiteFeedbackPageValidator)
}

export function getMyFeedbackThread(id: string): Promise<MySiteFeedbackThread> {
  return validatedRequest(`/api/users/site-feedback/${encodeURIComponent(id)}`, v => v.mySiteFeedbackThreadValidator)
}

export function createMyFeedbackReply(id: string, body: string, clientKey: string): Promise<SiteFeedbackReply> {
  return validatedRequest(`/api/users/site-feedback/${encodeURIComponent(id)}/replies`, v => v.siteFeedbackReplyValidator, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ body, clientKey } satisfies components['schemas']['CreateSiteFeedbackReplyRequest']),
  })
}

/** 读位置推进到指定管理员回复；其后的新回复保持未读。 */
export async function markMyFeedbackRead(id: string, lastReplyId: string): Promise<void> {
  const value = await request(`/api/users/site-feedback/${encodeURIComponent(id)}/read`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ lastReplyId } satisfies components['schemas']['MarkSiteFeedbackReadRequest']),
  })
  if (value !== null) throw new ApiError({ errorCode: 'INVALID_RESPONSE', retryable: false })
}

export async function getMyUnreadCount(): Promise<number> {
  const value = await request('/api/users/site-feedback/unread-count')
  if (!siteFeedbackUnreadCountValidator(value)) throw new ApiError({ errorCode: 'INVALID_RESPONSE', retryable: false })
  return (value as components['schemas']['SiteFeedbackUnreadCount']).count
}

// ---- 管理员侧 ----

export function listSiteFeedback(page: number, reason: SiteFeedbackReason | ''): Promise<SiteFeedbackPage> {
  const params = new URLSearchParams({ page: String(page), size: '25' })
  if (reason) params.set('reason', reason)
  return validatedRequest(`/api/admin/site-feedback?${params}`, v => v.adminSiteFeedbackPageValidator)
}

export function getSiteFeedback(id: string): Promise<SiteFeedbackDetail> {
  return validatedRequest(`/api/admin/site-feedback/${encodeURIComponent(id)}`, v => v.adminSiteFeedbackDetailValidator)
}

export function createAdminFeedbackReply(id: string, body: string, clientKey: string): Promise<SiteFeedbackReply> {
  return validatedRequest(`/api/admin/site-feedback/${encodeURIComponent(id)}/replies`, v => v.siteFeedbackReplyValidator, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ body, clientKey } satisfies components['schemas']['CreateSiteFeedbackReplyRequest']),
  })
}

/** 读位置推进到指定作者回复；其后的新回复保持未读。 */
export async function markAdminFeedbackRead(id: string, lastReplyId: string): Promise<void> {
  const value = await request(`/api/admin/site-feedback/${encodeURIComponent(id)}/read`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ lastReplyId } satisfies components['schemas']['MarkSiteFeedbackReadRequest']),
  })
  if (value !== null) throw new ApiError({ errorCode: 'INVALID_RESPONSE', retryable: false })
}

export async function deleteSiteFeedback(id: string): Promise<void> {
  const value = await request(`/api/admin/site-feedback/${encodeURIComponent(id)}`, { method: 'DELETE' })
  if (value !== null) throw new ApiError({ errorCode: 'INVALID_RESPONSE', retryable: false })
}

export async function updateSiteFeedbackStatus(id: string, status: SiteFeedbackStatus): Promise<void> {
  const value = await request(`/api/admin/site-feedback/${encodeURIComponent(id)}/status`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status } satisfies components['schemas']['UpdateSiteFeedbackStatusRequest']),
  })
  if (value !== null) throw new ApiError({ errorCode: 'INVALID_RESPONSE', retryable: false })
}
