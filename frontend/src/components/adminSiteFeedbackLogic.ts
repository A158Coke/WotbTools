import { normalizeApiError } from '../utils/http.js'

type AuthorLabelItem = { hasAuthor: boolean; authorDisplayName: string | null; authorUsername: string | null }

/** 4xx = 明确拒绝（可提示），其余视为歧义失败（需回读状态）。 */
export function isDefiniteStatusRejection(cause: unknown): boolean {
  const status = normalizeApiError(cause).status
  return status !== null && status >= 400 && status < 500
}

export function authorLabelOf(t: (key: string) => string, item: AuthorLabelItem): string {
  if (!item.hasAuthor) return t('siteFeedback.anonymous')
  return item.authorDisplayName || item.authorUsername || t('siteFeedback.anonymous')
}

export function lastAuthorReplyIdOf(detail: { replies: Array<{ id: string; authorRole: string }> }): string | null {
  for (let index = detail.replies.length - 1; index >= 0; index -= 1) {
    const reply = detail.replies[index]
    if (reply.authorRole === 'AUTHOR') return reply.id
  }
  return null
}