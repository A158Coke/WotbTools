import { expect, it } from 'vitest'
import { createRequestScope } from './requestScope.js'

it('同一 key 的新操作作废旧 token，settle 后旧 token 仍失效', () => {
  const scope = createRequestScope()
  const first = scope.begin('list')
  expect(scope.isCurrent('list', first)).toBe(true)
  const second = scope.begin('list')
  expect(scope.isCurrent('list', first)).toBe(false)
  expect(scope.isCurrent('list', second)).toBe(true)
  scope.settle('list', first)
  scope.settle('list', second)
  expect(scope.isCurrent('list', second)).toBe(true)
})

it('不同 key 的代次互不影响', () => {
  const scope = createRequestScope()
  const list = scope.begin('list')
  const thread = scope.begin('thread')
  expect(scope.isCurrent('list', list)).toBe(true)
  expect(scope.isCurrent('thread', thread)).toBe(true)
  expect(scope.takePending()).toEqual([])
})

it('invalidate 只记录在途 key，恢复集合取出后清空', () => {
  const scope = createRequestScope()
  scope.begin('list')
  const threadToken = scope.begin('thread')
  scope.settle('thread', threadToken)
  scope.invalidate()
  expect(scope.takePending()).toEqual(['list'])
  expect(scope.takePending()).toEqual([])
})

it('在途 key 被新操作覆盖后不再需要恢复', () => {
  const scope = createRequestScope()
  scope.begin('list')
  scope.invalidate()
  scope.begin('list')
  expect(scope.takePending()).toEqual([])
})

it('reset 丢弃在途与恢复需求', () => {
  const scope = createRequestScope()
  const token = scope.begin('list')
  scope.invalidate()
  scope.reset()
  expect(scope.takePending()).toEqual([])
  expect(scope.isCurrent('list', token)).toBe(false)
})

it('reset 后新请求的 token 不会与旧请求相同', () => {
  const scope = createRequestScope()
  const stale = scope.begin('list')
  scope.reset()
  const fresh = scope.begin('list')
  expect(fresh).not.toBe(stale)
  expect(scope.isCurrent('list', stale)).toBe(false)
  expect(scope.isCurrent('list', fresh)).toBe(true)
})

it('cancel 只作废指定 key 且不登记恢复', () => {
  const scope = createRequestScope()
  const list = scope.begin('list')
  const send = scope.begin('send')
  scope.cancel('send')
  expect(scope.isCurrent('send', send)).toBe(false)
  expect(scope.isCurrent('list', list)).toBe(true)
  scope.invalidate()
  expect(scope.takePending()).toEqual(['list'])
})

it('need 登记没有在途请求的恢复需求', () => {
  const scope = createRequestScope()
  scope.need('list')
  expect(scope.takePending()).toEqual(['list'])
})

it('reset/cancel 后旧请求迟到收尾不会抹掉新请求的恢复登记', () => {
  const scope = createRequestScope()
  const stale = scope.begin('thread')
  scope.reset()
  scope.begin('thread')
  scope.settle('thread', stale)
  scope.invalidate()
  expect(scope.takePending()).toEqual(['thread'])

  const cancelled = scope.begin('send')
  scope.cancel('send')
  scope.begin('send')
  scope.settle('send', cancelled)
  scope.invalidate()
  expect(scope.takePending()).toEqual(['send'])
})