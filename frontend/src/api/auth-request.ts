import { useAuth } from '../composables/useAuth.js'
import { ApiError, apiErrorFromResponse, apiFetch } from '../utils/http.js'

export async function request(url: string, options: RequestInit = {}): Promise<unknown | null> {
  const { token, ensureToken } = useAuth()
  if (!(await ensureToken(30))) throw new ApiError({ errorCode: 'AUTH_UNAUTHENTICATED', status: 401, retryable: false })
  const headers = { ...(options.headers || {}) } as Record<string, string>
  if (token()) headers.Authorization = `Bearer ${token()}`
  const response = await apiFetch(url, { ...options, headers })
  if (!response.ok) throw await apiErrorFromResponse(response)
  if (response.status === 204) return null
  try { return await response.json() as unknown }
  catch (cause) { throw new ApiError({ errorCode: 'INVALID_RESPONSE', retryable: false, cause }) }
}
