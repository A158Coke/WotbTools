/**
 * 发送方幂等键。同一次发送的失败重试必须复用同一个 key（服务端按
 * (feedback, role, sender, key) 唯一），否则丢失 201 后的重试会重复入库。
 * crypto.randomUUID 不可用时退回时间戳+随机串，仍满足 `[A-Za-z0-9_-]{8,64}`。
 */
export function newIdempotencyKey(): string {
  const cryptoApi = globalThis.crypto
  if (cryptoApi?.randomUUID) return cryptoApi.randomUUID().replaceAll('-', '')
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`
}