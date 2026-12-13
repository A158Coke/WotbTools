import type { components } from './generated/http-contract.js'
import { backendHealthValidator, recommendationCategoryValidator } from './generated/validators/core.js'
import { ApiError, apiFetch, requireOk } from '../utils/http.js'
import { Feature } from '../app/featureCapabilities.js'
import { useFeatureGate } from '../composables/useFeatureGate.js'

type Schemas = components['schemas']
export type RecommendationCategory = Schemas['RecommendationCategory']

export async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch (error) {
    if (error instanceof SyntaxError) throw new ApiError({ errorCode: 'INVALID_RESPONSE', retryable: false })
    throw error
  }
}

export async function getCreatorAvailability(signal?: AbortSignal): Promise<{ supported: boolean }> {
  const response = await requireOk(await apiFetch('/api/health', { signal, cache: 'no-store' }))
  const health: unknown = await readJson(response)
  if (!backendHealthValidator(health)) throw new ApiError({ errorCode: 'INVALID_RESPONSE' })
  const capabilities = (health as Schemas['BackendHealth']).capabilities ?? []
  return { supported: capabilities.includes('recommendations-v1') }
}

export async function listRecommendationCategories(signal?: AbortSignal): Promise<RecommendationCategory[]> {
  if (!useFeatureGate().requireFeature(Feature.CREATORS)) {
    throw new ApiError({ errorCode: 'NETWORK_ERROR', retryable: true })
  }
  const response = await requireOk(await apiFetch('/api/recommendations/categories', { signal }))
  const value: unknown = await readJson(response)
  if (!Array.isArray(value)) throw new ApiError({ errorCode: 'INVALID_RESPONSE' })
  return value.map(item => {
    if (!recommendationCategoryValidator(item)) throw new ApiError({ errorCode: 'INVALID_RESPONSE' })
    return item as RecommendationCategory
  })
}
