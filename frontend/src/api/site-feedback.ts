import type { components } from './generated/http-contract.js'
import {
  createSiteFeedbackResponseValidator, adminSiteFeedbackPageValidator, adminSiteFeedbackDetailValidator,
  mySiteFeedbackPageValidator, mySiteFeedbackThreadValidator, siteFeedbackReplyValidator,
  siteFeedbackUnreadCountValidator,
} from './generated/contract-validators.js'
import { request } from './ai-review-feedback.js'
import { ApiError } from '../utils/http.js'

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
  const value = await request('/api/site-feedback', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  if (!createSiteFeedbackResponseValidator(value)) throw new ApiError({ errorCode: 'INVALID_RESPONSE', retryable: false })
  return value as Created
}

// ---- 作者侧（自己的反馈与回复线程）----

export async function listMyFeedback(page: number, beforeId?: string): Promise<MySiteFeedbackPage> {
  const params = new URLSearchParams({ page: String(page), size: '25' })
  // 稳定游标：只取比已加载最后一条更旧的反馈，插入/删除不会移动页边界
  if (beforeId !== undefined) params.set('beforeId', beforeId)
  const value = await request(`/api/users/site-feedback?${params}`)
  if (!mySiteFeedbackPageValidator(value)) throw new ApiError({ errorCode: 'INVALID_RESPONSE', retryable: false })
  return value as MySiteFeedbackPage
}

export async function getMyFeedbackThread(id: string): Promise<MySiteFeedbackThread> {
  const value = await request(`/api/users/site-feedback/${encodeURIComponent(id)}`)
  if (!mySiteFeedbackThreadValidator(value)) throw new ApiError({ errorCode: 'INVALID_RESPONSE', retryable: false })
  return value as MySiteFeedbackThread
}

export async function createMyFeedbackReply(id: string, body: string, clientKey: string): Promise<SiteFeedbackReply> {
  const value = await request(`/api/users/site-feedback/${encodeURIComponent(id)}/replies`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ body, clientKey } satisfies components['schemas']['CreateSiteFeedbackReplyRequest']),
  })
  if (!siteFeedbackReplyValidator(value)) throw new ApiError({ errorCode: 'INVALID_RESPONSE', retryable: false })
  return value as SiteFeedbackReply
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

export async function listSiteFeedback(page: number, reason: SiteFeedbackReason | ''): Promise<SiteFeedbackPage> {
  const params = new URLSearchParams({ page: String(page), size: '25' })
  if (reason) params.set('reason', reason)
  const value = await request(`/api/admin/site-feedback?${params}`)
  if (!adminSiteFeedbackPageValidator(value)) throw new ApiError({ errorCode: 'INVALID_RESPONSE', retryable: false })
  return value as SiteFeedbackPage
}

export async function getSiteFeedback(id: string): Promise<SiteFeedbackDetail> {
  const value = await request(`/api/admin/site-feedback/${encodeURIComponent(id)}`)
  if (!adminSiteFeedbackDetailValidator(value)) throw new ApiError({ errorCode: 'INVALID_RESPONSE', retryable: false })
  return value as SiteFeedbackDetail
}

export async function createAdminFeedbackReply(id: string, body: string, clientKey: string): Promise<SiteFeedbackReply> {
  const value = await request(`/api/admin/site-feedback/${encodeURIComponent(id)}/replies`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ body, clientKey } satisfies components['schemas']['CreateSiteFeedbackReplyRequest']),
  })
  if (!siteFeedbackReplyValidator(value)) throw new ApiError({ errorCode: 'INVALID_RESPONSE', retryable: false })
  return value as SiteFeedbackReply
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
