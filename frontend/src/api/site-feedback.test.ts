import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const requestMock = vi.fn()
const validatorState = vi.hoisted(() => ({
  shouldFail: false,
  deferred: null as { promise: Promise<unknown>; resolve: (value: unknown) => void } | null,
}))

vi.mock('./auth-request.js', () => ({
  request: (...args: unknown[]) => requestMock(...args),
}))

describe('site-feedback reply write ordering and validator chunk recovery', () => {
  beforeEach(() => {
    vi.resetModules()
    requestMock.mockReset()
    validatorState.shouldFail = false
    validatorState.deferred = null
  })

  afterEach(() => {
    vi.doUnmock('./generated/validators/site-feedback.js')
    vi.restoreAllMocks()
  })

  it('does not send author or admin reply POSTs when the cold validator chunk fails to load, then succeeds on retry with the same clientKey', async () => {
    const validReply = {
      id: 'reply-1',
      authorRole: 'USER',
      body: 'follow-up details',
      createdAt: '2026-12-06T00:00:00Z',
    }
    vi.doMock('./generated/validators/site-feedback.js', async () => {
      if (validatorState.shouldFail) return Promise.reject(new Error('chunk load failed'))
      return {
        siteFeedbackReplyValidator: (value: unknown) => Boolean(value && typeof value === 'object' && 'id' in value),
        adminSiteFeedbackPageValidator: () => true,
        adminSiteFeedbackDetailValidator: () => true,
        mySiteFeedbackPageValidator: () => true,
        mySiteFeedbackThreadValidator: () => true,
      }
    })

    validatorState.shouldFail = true
    const api = await import('./site-feedback.js')
    const clientKey = '00000000-0000-4000-8000-000000000001'

    await expect(api.createMyFeedbackReply('fb-1', 'follow-up details', clientKey)).rejects.toThrow()
    await expect(api.createAdminFeedbackReply('fb-1', 'admin answer', clientKey)).rejects.toThrow()
    expect(requestMock).not.toHaveBeenCalled()

    // Retry after transient chunk error: cache was cleared, so retry loads validators and sends POST with the same clientKey.
    validatorState.shouldFail = false
    requestMock.mockResolvedValueOnce(validReply)
    const userResult = await api.createMyFeedbackReply('fb-1', 'follow-up details', clientKey)
    expect(userResult).toEqual(validReply)
    expect(requestMock).toHaveBeenCalledTimes(1)
    expect(requestMock).toHaveBeenLastCalledWith('/api/users/site-feedback/fb-1/replies', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ body: 'follow-up details', clientKey }),
    }))

    const adminReply = { ...validReply, id: 'reply-2', authorRole: 'ADMIN', body: 'admin answer' }
    requestMock.mockResolvedValueOnce(adminReply)
    const adminResult = await api.createAdminFeedbackReply('fb-1', 'admin answer', clientKey)
    expect(adminResult).toEqual(adminReply)
    expect(requestMock).toHaveBeenCalledTimes(2)
    expect(requestMock).toHaveBeenLastCalledWith('/api/admin/site-feedback/fb-1/replies', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ body: 'admin answer', clientKey }),
    }))
  })

  it('keeps GET requests running in parallel with lazy validator chunk loading', async () => {
    let resolveChunk!: (value: unknown) => void
    const chunkGate = new Promise(resolve => { resolveChunk = resolve })
    vi.doMock('./generated/validators/site-feedback.js', async () => {
      await chunkGate
      return {
        mySiteFeedbackThreadValidator: () => true,
        mySiteFeedbackPageValidator: () => true,
        adminSiteFeedbackPageValidator: () => true,
        adminSiteFeedbackDetailValidator: () => true,
        siteFeedbackReplyValidator: () => true,
      }
    })
    requestMock.mockResolvedValue({ id: 'fb-1', replies: [] })
    const api = await import('./site-feedback.js')

    const pending = api.getMyFeedbackThread('fb-1')
    expect(requestMock).toHaveBeenCalledTimes(1)
    expect(requestMock).toHaveBeenCalledWith('/api/users/site-feedback/fb-1', undefined)

    resolveChunk(undefined)
    await expect(pending).resolves.toEqual({ id: 'fb-1', replies: [] })
  })
})
