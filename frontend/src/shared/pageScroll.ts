import type { InjectionKey } from 'vue'

export type ScrollMode = 'document' | 'main' | 'pane'
export type ScrollContext = Record<string, string | number | boolean | null>

export interface ScrollScope {
  id: string
  protected: boolean
  active(): boolean
  element(): HTMLElement | null
  rendered(): { key: string; context: ScrollContext; version: number } | null
}

export interface PageScroll {
  epoch(): number
  selected(): string | undefined
  context(id: string): ScrollContext | undefined
  register(scope: ScrollScope): () => void
  activate(scope: ScrollScope): void
  deactivate(scope: ScrollScope): void
  begin(scope: ScrollScope, key: string): boolean
  commit(scope: ScrollScope, changed: boolean): void
  identityChanged(): void
}

export const PAGE_SCROLL_KEY: InjectionKey<PageScroll> = Symbol('pageScroll')

export function datasetKey(context: ScrollContext): string {
  return JSON.stringify(Object.keys(context).sort().map(key => [key, context[key]]))
}
