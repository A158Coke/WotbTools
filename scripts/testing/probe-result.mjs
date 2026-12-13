function key({ file, name }) {
  return JSON.stringify([file, name]);
}

export function classifyProbeRun(processResult, report, expected, source, baseline) {
  const { status: exitCode, signal, error } = processResult;
  const timedOut = error?.code === 'ETIMEDOUT';
  const tests = Array.isArray(report?.tests) ? report.tests : [];
  const executed = tests.filter((test) => test.state === 'passed' || test.state === 'failed');
  const failed = executed.filter((test) => test.state === 'failed');
  const receipt = { exitCode, signal, timedOut, expected, executed, failed };
  const result = (status, reason) => ({ ...receipt, status, reason });
  if (timedOut || signal) return result('inconclusive', timedOut ? 'timeout' : 'signal');
  if (error || !report || report.schemaVersion !== 1 || !Array.isArray(report.tests)
      || !Array.isArray(report.infrastructureErrors)) {
    return result('not-executed', error?.code ?? 'missing-or-invalid-report');
  }
  if (report.infrastructureErrors.length || report.reason === 'interrupted') {
    return result('inconclusive', 'collection-setup-or-unhandled-error');
  }
  const executedKeys = new Set(executed.map(key));
  if (!expected.length || executed.length !== expected.length
      || expected.some((oracle) => !executedKeys.has(key(oracle)))) {
    return result('not-executed', 'oracle-selection-mismatch');
  }
  if (!failed.length && exitCode === 0 && report.reason === 'passed') {
    return result(baseline ? 'passed' : 'survived', null);
  }
  if (!failed.length || exitCode !== 1 || report.reason !== 'failed') {
    return result('inconclusive', 'exit-report-mismatch');
  }
  if (baseline) return result('baseline-red', 'oracle-failed');

  // 仅将目标测试中的断言，或源文件自身抛出的运行时错误计为捕获。
  // 夹具/外部错误与无法归因的测试失败保留原始堆栈，供人工审查。
  function attributable(test, { name, message, stack, hookFailure }) {
    if (name === 'BrowserAssertion') return expected.every(({ runner }) => runner === 'browser');
    if (hookFailure || !stack) return false;
    const firstFrame = stack.replaceAll('\\', '/').split('\n')
      .find((line) => /^\s+at\s/.test(line) && /:\d+:\d+\)?$/.test(line)
        && !/\/node_modules\/(?:@vitest\/|chai\/|vite-node\/)/.test(line));
    if (name === 'AssertionError') {
      const oracle = expected.find((entry) => key(entry) === key(test));
      const marker = '/' + test.file + ':';
      if (!firstFrame?.includes(marker)) return false;
      if (oracle?.assertionTags?.length) {
        return oracle.assertionTags.some((tag) => typeof message === 'string' && message.startsWith(tag + ':'));
      }
      const line = Number(firstFrame.split(marker).at(-1).split(':')[0]);
      return oracle?.assertionLines?.includes(line) ?? false;
    }
    return firstFrame?.includes('/' + source + ':') ?? false;
  }
  return failed.every((test) => test.errors?.length && test.errors.every((error) => attributable(test, error)))
    ? result('killed', 'oracle-failed')
    : result('inconclusive', 'unattributed-oracle-error');
}
