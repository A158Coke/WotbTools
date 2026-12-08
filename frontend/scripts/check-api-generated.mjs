import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const frontendRoot = fileURLToPath(new URL('..', import.meta.url))
const generatedDir = 'src/api/generated'

const diffResult = (() => {
  try {
    execFileSync('git', ['diff', '--exit-code', '--', generatedDir], { cwd: frontendRoot, stdio: 'inherit' })
    return true
  } catch {
    return false
  }
})()

const untracked = execFileSync(
  'git',
  ['ls-files', '--others', '--exclude-standard', '--', generatedDir],
  { cwd: frontendRoot, encoding: 'utf8' },
).trim()

if (untracked) {
  console.error(`Untracked generated files under ${generatedDir}:\n${untracked}`)
}
if (!diffResult || untracked) {
  process.exit(1)
}
