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
  preview:            [true, true, false, false],
  'preview-link':     [true, false, true, false],
  'preview-stage':    [true, false, true, false],
  'preview-promote':  [true, false, true, true],
  'preview-withdraw': [true, false, false, true],
  'preview-retry':    [true, false, true, true],
  'preview-rollback': [true, false, true, true],
  sign:               [false, true, false, false],
  stage:              [false, false, true, true],
  promote:            [false, false, true, true],
  withdraw:           [false, false, false, true],
}
test('manual, dispatch form and hosted runner agree on every release action', () => {
  const docs = read('docs/desktop/windows.md')
  const documented = [...docs.matchAll(/^\| \x60([a-z-]+)\x60 \|/gm)].map(match => match[1])
  assert.deepEqual(options, Object.keys(matrix))
  assert.deepEqual(documented, options)
  for (const [op, expected] of Object.entries(matrix)) {
    const [preview, build, restore, write] = expected
    assert.deepEqual(plan(op, 'share'), { preview, build, restore, write })
    if (preview) assert.throws(() => plan(op, 'aliyun'), /Preview 仅支持清华云盘/)
    else assert.deepEqual(plan(op, 'aliyun'), { preview, build, restore, write })
  }
  assert.throws(() => plan('preview-sign', 'share'))
  assert.throws(() => plan('preview-stage', 'unknown'))
  const host = read('desktop/windows/release/hosted.ps1')
  assert.match(host, /\$preview = \$plan.preview -eq 'true'/)
  assert.match(host, /elseif \(\$preview\) \{\s*node desktop\/windows\/release\/preview\.cjs/)
  assert.match(host, /else \{\s*node desktop\/windows\/release\/publish\.cjs/)
  assert.match(read('desktop/windows/release/preview.cjs'), /op: 'withdraw'/)
  assert.match(read('desktop/windows/release/publish.cjs'), /await send\('stable', 'withdraw'/)
})
test('manual Preview rejects retired hosting before archive access or output', () => {
  const { spawnSync } = require('node:child_process')
  const preflight = workflow.jobs.detect.steps.find(step => step.run?.endsWith('/dispatch.cjs'))
  assert.equal(job.needs, 'detect')
  assert.equal(preflight.if, "github.event_name == 'workflow_dispatch'")
  for (const operation of ['preview-stage', 'preview-promote']) {
    for (const entry of ['dispatch.cjs', 'preview.cjs']) {
      const result = spawnSync(process.execPath, [resolve(__dirname, entry)], {
        encoding: 'utf8', env: { ...process.env, OPERATION: operation, DELIVERY: 'aliyun', GITHUB_OUTPUT: '' },
      })
      assert.equal(result.status, 1)
      assert.match(result.stderr, /Preview 仅支持清华云盘/)
      assert.equal(result.stdout, '')
    }
  }
})

test('only the main dispatch gets scoped release inputs, with no write credential for share readback', () => {
  assert.deepEqual(Object.keys(workflow.on), ['push', 'workflow_dispatch'])
  assert.match(job.if, /refs\/heads\/main/)
  assert.equal(job.environment, undefined)
  assert.equal(job['runs-on'], 'windows-2025')
  const [sign, , publish] = job.steps.filter(step => step.run?.endsWith('/hosted.ps1'))
  assert.match(sign.if, /steps.archive.outputs.reuse != 'true'/)
  assert.match(publish.if, /steps.plan.outputs.build == 'false'/)
  assert.equal(sign.env.ORIGIN_KEY, undefined)
  assert.match(sign.env.PREVIEW_PFX, /inputs.operation == 'preview'\) && secrets.WINDOWS_PREVIEW_PFX_BASE64/)
  assert.match(sign.env.STABLE_PFX, /inputs.operation == 'sign' && secrets.WINDOWS_STABLE_PFX_BASE64/)
  assert.doesNotMatch(JSON.stringify(publish.env), /PFX/)
  assert.match(publish.env.ORIGIN_KEY, /steps.plan.outputs.preview != 'true' && secrets.WINDOWS_ORIGIN_KEY/)
  for (const step of [sign, publish]) {
    assert.doesNotMatch(JSON.stringify(step.env), /ARCHIVE_PASSWORD|RECORD_PFX/)
    assert.match(step.env.RELEASE_PLAN, /toJSON\(steps.plan.outputs\)/)
  }
  assert.doesNotMatch(read('.github/workflows/ci-windows.yml'), /secrets\./)
})

test('manual release follows repository write access for both dispatch and rerun', () => {
  const authorization = read('desktop/windows/release/authorize.ps1')
  assert.match(authorization, /GITHUB_ACTOR, .env:GITHUB_TRIGGERING_ACTOR/)
  assert.match(authorization, /collaborators.*permission/)
  assert.match(authorization, /'admin','maintain','write'/)
  assert.ok(job.steps.findIndex(step => step.run?.endsWith('/authorize.ps1')) <
    job.steps.findIndex(step => step.run?.endsWith('/hosted.ps1')))
  assert.doesNotMatch(JSON.stringify(job) + authorization + read('desktop/windows/release/hosted.ps1'), /OPERATORS/)
})

test('signed outputs use GitHub provenance and an unpublished draft without a second signing secret', () => {
  const release = JSON.stringify(job)
  assert.match(release, /actions\/attest-build-provenance@[0-9a-f]{40}/)
  assert.doesNotMatch(release, /ARCHIVE_PASSWORD|RECORD_PFX|RECORD_CERT|prior_run/)
  const transfer = read('desktop/windows/release/draft.ps1')
  assert.match(transfer, /gh attestation verify .*--source-digest .*--source-ref refs\/heads\/main/)
  assert.match(transfer, /gh release create .*--draft --target/)
  assert.doesNotMatch(transfer, /gh release publish|--draft=false/)
})

test('Preview shares the Android token only for cloud transfer and keeps its own destination', () => {
  const steps = Object.values(workflow.jobs).flatMap(job => job.steps)
  const consumers = steps.filter(step => step.env?.CLOUD_TOKEN)
  assert.equal(consumers.length, 1)
  const upload = consumers[0]
  assert.match(upload.run, /release\/cloud\.cjs$/)
  assert.equal(upload.env.CLOUD_TOKEN, '${{ secrets.TSINGHUA_CLOUD_TOKEN }}')
  assert.equal(upload.env.CLOUD_REPO, '${{ secrets.WINDOWS_PREVIEW_CLOUD_REPO }}')
  assert.equal(upload.env.CLOUD_DIR, '${{ secrets.WINDOWS_PREVIEW_CLOUD_DIR }}')
  assert.equal(upload.env.ORIGIN_KEY, undefined)
  const ready = job.steps.find(step => step.env?.CLOUD_READY)
  assert.match(ready.env.CLOUD_READY, /secrets\.TSINGHUA_CLOUD_TOKEN != ''/)
  assert.match(read('desktop/windows/release/setup-repository.ps1'), /'TSINGHUA_CLOUD_TOKEN'/)
})
