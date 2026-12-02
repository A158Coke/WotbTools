export function bind<H, A extends unknown[], R>(
  host: H,
  fn: (host: H, ...args: A) => R,
): (...args: A) => R {
  return (...args) => fn(host, ...args);
}

// 循环依赖的场景先绑定方法，首次调用时再取得已装配的宿主。
export function bindHost<H, A extends unknown[], R>(
  getHost: () => H,
  fn: (host: H, ...args: A) => R,
): (...args: A) => R {
  return (...args) => fn(getHost(), ...args)
}
