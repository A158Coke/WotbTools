import type { components } from './generated/http-contract.js'
import { createAiReviewFeedbackResponseValidator, adminAiReviewFeedbackPageValidator, adminAiReviewFeedbackDetailValidator } from './generated/validators/admin.js'
import { request } from './auth-request.js'
import { ApiError } from '../utils/http.js'

type Request = components['schemas']['CreateAiReviewFeedbackRequest']
type Created = components['schemas']['CreateAiReviewFeedbackResponse']
type Page = components['schemas']['AdminAiReviewFeedbackPage']
type Detail = components['schemas']['AdminAiReviewFeedbackDetail']
export type FeedbackReason = components['schemas']['AiReviewFeedbackReason']
export type FeedbackStatus = components['schemas']['FeedbackStatus']
export const feedbackReasons: readonly FeedbackReason[] = Object.freeze([
  'FACT_ERROR', 'BAD_JUDGMENT', 'MISSED_KEY_POINT', 'TOO_AI_LIKE',
  'TOO_VAGUE', 'TOO_VERBOSE', 'UNHELPFUL_ADVICE', 'OTHER',
])
export const feedbackStatuses: readonly FeedbackStatus[] = Object.freeze(['PENDING', 'FIXED'])

export async function createFeedback(body: Request): Promise<Created> {
  const value = await request('/api/ai-review-feedback', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  if (!createAiReviewFeedbackResponseValidator(value)) throw new ApiError({ errorCode: 'INVALID_RESPONSE', retryable: false })
  return value as Created
}

export async function listFeedback(page: number, reason: FeedbackReason | ''): Promise<Page> {
  const params = new URLSearchParams({ page: String(page), size: '25' })
  if (reason) params.set('reason', reason)
  const value = await request(`/api/admin/ai-review-feedback?${params}`)
  if (!adminAiReviewFeedbackPageValidator(value)) throw new ApiError({ errorCode: 'INVALID_RESPONSE', retryable: false })
  return value as Page
}

export async function getFeedback(id: string): Promise<Detail> {
  const value = await request(`/api/admin/ai-review-feedback/${encodeURIComponent(id)}`)
  if (!adminAiReviewFeedbackDetailValidator(value)) throw new ApiError({ errorCode: 'INVALID_RESPONSE', retryable: false })
  return value as Detail
}

export async function deleteFeedback(id: string): Promise<void> {
  const value = await request(`/api/admin/ai-review-feedback/${encodeURIComponent(id)}`, { method: 'DELETE' })
  if (value !== null) throw new ApiError({ errorCode: 'INVALID_RESPONSE', retryable: false })
}

export async function updateFeedbackStatus(id: string, status: FeedbackStatus): Promise<void> {
  const value = await request(`/api/admin/ai-review-feedback/${encodeURIComponent(id)}/status`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status }),
  })
  if (value !== null) throw new ApiError({ errorCode: 'INVALID_RESPONSE', retryable: false })
}
