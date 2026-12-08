import { writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

function errorsOf(errors = []) {
  return errors.map(({ name, nameStr, message, stack, stackStr }) => ({
    name: name ?? nameStr, message, stack: stackStr ?? stack,
    hookFailure: /\b(?:callSuiteHook|callCleanupHooks|callTestHooks)\b/.test(stack ?? stackStr ?? ''),
  }));
}

class ProbeVitestReporter {
  onTestRunEnd(modules, unhandledErrors, reason) {
    const tests = [];
    const infrastructureErrors = errorsOf(unhandledErrors);
    function collectSuiteErrors(suite) {
      infrastructureErrors.push(...errorsOf(suite.errors()));
      for (const child of suite.children) if (child.type === 'suite') collectSuiteErrors(child);
    }
    for (const module of modules) {
      collectSuiteErrors(module);
      const file = relative(process.env.WOTB_PROBE_CHECKOUT, module.moduleId).replaceAll('\\', '/');
      for (const test of module.children.allTests()) {
        const { state, errors } = test.result();
        tests.push({ file, name: test.fullName, state, errors: errorsOf(errors) });
      }
    }
    writeFileSync(process.env.WOTB_PROBE_REPORT, JSON.stringify({
      schemaVersion: 1, reason, tests, infrastructureErrors,
    }, null, 2));
  }
}

const [file, pattern] = process.argv.slice(2);
const requireFromFrontend = createRequire(join(process.cwd(), 'package.json'));
const { startVitest } = await import(pathToFileURL(requireFromFrontend.resolve('vitest/node')));
await startVitest('test', [file], {
  run: true, testNamePattern: pattern, reporters: [new ProbeVitestReporter()], pool: 'threads', maxWorkers: 1,
});
