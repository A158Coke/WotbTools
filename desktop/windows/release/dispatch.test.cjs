const test = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { resolve } = require('node:path')
const yaml = require('js-yaml')
const { plan } = require('./dispatch.cjs')
const read = path => readFileSync(resolve(__dirname, '../../..', path), 'utf8')
const workflow = yaml.load(read('.github/workflows/windows-release.yml'))
const job = workflow.jobs.release
const options = workflow.on.workflow_dispatch.inputs.operation.options
const matrix = {
  preview:            [true, true, true, false, true, false],
  'preview-link':     [true, false, true, true, true, false],
  'preview-stage':    [true, false, false, true, true, false],
  'preview-promote':  [true, false, false, true, true, true],
  'preview-withdraw': [true, false, false, false, false, true],
  sign:               [false, true, true, false, true, false],
  stage:              [false, false, false, true, true, true],
  promote:            [false, false, false, true, true, true],
  withdraw:           [false, false, false, false, false, true],
}
test('manual, dispatch form and hosted runner agree on every release action', () => {
  const docs = read('docs/desktop/windows.md')
  const documented = [...docs.matchAll(/^\| \x60([a-z-]+)\x60 \|/gm)].map(match => match[1])
  assert.deepEqual(options, Object.keys(matrix))
  assert.deepEqual(documented, options)
  for (const [op, expected] of Object.entries(matrix)) {
    const [preview, build, seal, restore, archive, write] = expected
    assert.deepEqual(plan(op, 'share'), { preview, build, seal, restore, archive, write })
    assert.equal(plan(op, 'aliyun').write, write || op === 'preview-stage')
  }
  assert.throws(() => plan('preview-sign', 'share'))
  assert.throws(() => plan('preview-stage', 'unknown'))
  const host = read('desktop/windows/release/hosted.ps1')
  assert.match(host, /\$preview = \$plan.preview -eq 'true'/)
  assert.match(host, /if \(\$preview\) \{\s*if \(\$build\)[^\n]+\s*node desktop\/windows\/release\/preview\.cjs/)
  assert.match(host, /elseif \(!\$build\) \{ node desktop\/windows\/release\/publish\.cjs/)
  assert.match(read('desktop/windows/release/preview.cjs'), /await send\('preview', 'withdraw'/)
  assert.match(read('desktop/windows/release/publish.cjs'), /await send\('stable', 'withdraw'/)
})
test('only the main dispatch gets scoped release inputs, with no write credential for share readback', () => {
  assert.deepEqual(Object.keys(workflow.on), ['workflow_dispatch'])
  assert.match(job.if, /refs\/heads\/main/)
  assert.equal(job.environment, undefined)
  assert.equal(job['runs-on'], 'windows-2025')
  const [sign, publish] = job.steps.filter(step => step.run?.endsWith('/hosted.ps1'))
  assert.equal(sign.if, "steps.plan.outputs.seal == 'true'")
  assert.equal(publish.if, "steps.plan.outputs.seal == 'false'")
  assert.equal(sign.env.ORIGIN_KEY, undefined)
  assert.match(sign.env.PREVIEW_PFX, /inputs.operation == 'preview' && secrets.WINDOWS_PREVIEW_PFX_BASE64/)
  assert.match(sign.env.STABLE_PFX, /inputs.operation == 'sign' && secrets.WINDOWS_STABLE_PFX_BASE64/)
  assert.doesNotMatch(JSON.stringify(publish.env), /PFX/)
  assert.match(publish.env.ORIGIN_KEY, /steps.plan.outputs.write == 'true' && secrets.WINDOWS_ORIGIN_KEY/)
  for (const step of [sign, publish]) {
    assert.match(step.env.ARCHIVE_PASSWORD, /outputs.archive == 'true'/)
    assert.match(step.env.RELEASE_PLAN, /toJSON\(steps.plan.outputs\)/)
  }
  assert.doesNotMatch(read('.github/workflows/ci-windows.yml'), /secrets\./)
})
