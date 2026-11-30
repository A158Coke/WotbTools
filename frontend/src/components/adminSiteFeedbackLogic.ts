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

type Translate = (key: string) => string

export function previewText(value: string | null, max = 120): string {
  const chars = [...(value || '')]
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : (value || '—')
}

export function reasonLabels(t: Translate, codes: readonly string[]): string {
  return codes.map(code => t(`siteFeedback.reasons.${code}`)).join(', ')
}

export function fmtTime(value: string): string { return new Date(value).toLocaleString() }

export function statusOptions(t: Translate, statuses: readonly string[], saving: boolean) {
  return statuses.map(value => ({ value, label: t('siteFeedback.status.' + value), disabled: saving }))
}
