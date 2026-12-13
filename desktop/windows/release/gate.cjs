const fs = require('node:fs')
const { execFileSync } = require('node:child_process')
const { compare, requireValue: check } = require('./policy.cjs')
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value) && !/^0+$/.test(value)
function versionAt(ref, read = path => JSON.parse(git('show', ref + ':desktop/windows/' + path))) {
  const { version } = read('package.json')
  const lock = read('package-lock.json')
  check(lock.version === version && lock.packages[''].version === version, 'Windows lock mismatch')
  compare(version, version)
  return version
}
function bump(before, after) {
  const diff = compare(after, before)
  check(diff >= 0, 'Windows downgrade refused')
  return !diff ? 'unchanged' : after.startsWith('0.') ? 'candidate' : 'stable requires manual release'
}
function push(env, event, run = git, version = versionAt) {
  check(env.GITHUB_EVENT_NAME === 'push' && env.GITHUB_REPOSITORY === 'A158Coke/WotbTools' &&
    env.GITHUB_REF === 'refs/heads/main' && env.GITHUB_REF_PROTECTED === 'true' &&
    event.ref === env.GITHUB_REF && event.after === env.GITHUB_SHA && event.forced === false &&
    sha(event.before) && sha(event.after) && run('rev-parse', 'HEAD') === event.after, 'Invalid main push')
  run('merge-base', '--is-ancestor', event.before, event.after)
  return bump(version(event.before), version(event.after))
}
function fresh(source, version) {
  check(sha(source) && versionAt(source) === version && version.startsWith('0.'), 'Wrong Preview source')
  git('fetch', '--no-tags', 'https://github.com/A158Coke/WotbTools.git', 'refs/heads/main')
  git('merge-base', '--is-ancestor', source, 'FETCH_HEAD')
  const diff = compare(versionAt('FETCH_HEAD'), version)
  check(diff >= 0, 'main regressed')
  return diff === 0
}
if (require.main === module) {
  const e = process.env
  let result = push(e, JSON.parse(fs.readFileSync(e.GITHUB_EVENT_PATH)))
  const version = versionAt(e.GITHUB_SHA)
  if (result === 'candidate' && e.AUTO_ENABLED !== 'true') result = 'automation disabled'
  if (result === 'candidate' && !fresh(e.GITHUB_SHA, version)) result = 'superseded'
  if (e.OPERATION === 'preview') check(result === 'candidate', 'Candidate no longer eligible: ' + result)
  console.log(result, version)
  fs.appendFileSync(e.GITHUB_STEP_SUMMARY, 'Windows ' + version + ' — ' + result + '\n')
  fs.appendFileSync(e.GITHUB_OUTPUT, 'run=' + (result === 'candidate') + '\nversion=' + version + '\n')
}
module.exports = { bump, versionAt, push, fresh }
