import { cpSync, existsSync, lstatSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { execute } from './process.mjs'

const launcherOptions = ['MAVEN_ARGS', 'MAVEN_OPTS', 'MAVEN_DEBUG_OPTS', 'JAVA_TOOL_OPTIONS',
  'JDK_JAVA_OPTIONS', '_JAVA_OPTIONS']
const runtime = /^(JAVA_HOME|MAVEN_SKIP_RC|DOCKER_(HOST|TLS_VERIFY|CERT_PATH|CONFIG)|TESTCONTAINERS_.*|HTTP_PROXY|HTTPS_PROXY|NO_PROXY)$/i

// Never log option values. Unknown properties/goals cannot establish CI-equivalent coverage.
function standardOptions(value) {
  return value.trim().split(/\s+/).every(arg => !arg ||
    /^-X(ms|mx|ss)\d+[kmgt]?$/i.test(arg) ||
    /^-XX:(?:MaxMetaspaceSize|MaxRAMPercentage|ActiveProcessorCount)=\d+(?:\.\d+)?[kmgt]?$/i.test(arg) ||
    /^-D(?:https?\.(?:proxyHost|proxyPort|nonProxyHosts)|javax\.net\.ssl\.(?:trustStore|keyStore)(?:Type|Password)?|file\.encoding|java\.net\.useSystemProxies)=\S+$/.test(arg))
}

export function prepareMaven(root, env, source = process.env) {
  const cwd = join(root, 'java')
  const sources = []
  const extra = Object.fromEntries(Object.entries(source).filter(([key]) => runtime.test(key)))
  if (source.MAVEN_BASEDIR || source.MAVEN_CONFIG) sources.push('MAVEN_BASEDIR/MAVEN_CONFIG')
  for (const key of launcherOptions) {
    if (!source[key]) continue
    if (!standardOptions(source[key]) || /Password=/.test(source[key]) && !key.startsWith('MAVEN_')) sources.push(key)
    else extra[key] = source[key]
  }
  const files = ['.mvn/maven.config', '.mvn/jvm.config']
  for (const name of files.flatMap(f => [f, 'java/' + f])) {
    const file = join(root, name)
    if (existsSync(file) && !standardOptions(readFileSync(file, 'utf8'))) sources.push(name)
  }
  if (!source.MAVEN_SKIP_RC) {
    for (const file of ['/etc/mavenrc', '/usr/local/etc/mavenrc', join(env.HOME || env.USERPROFILE || '', '.mavenrc')])
      if (existsSync(file) && readFileSync(file, 'utf8').split(/\r?\n/).some(s => !/^\s*(#|$)/.test(s)))
        sources.push(file)
  }
  if (sources.length) return { reason: 'maven_override', fix: 'Review or remove nonstandard options in ' + sources.join(', ') }
  if (!statSync(join(cwd, 'settings-ci.xml'), { throwIfNoEntry: false })?.isFile())
    return { reason: 'dependency_not_ready', fix: 'Restore java/settings-ci.xml' }
  const stale = ['frontend/dist', 'java/target', 'java/wotb-core/target', 'java/wotb-web/target',
    'java/.m2repo'].find(p => existsSync(join(root, p)))
  if (stale) return { reason: 'stale_inputs', fix: 'Exclude generated inputs from the candidate: ' + stale }
  const cache = source.WOTB_PREFLIGHT_MAVEN_CACHE
  if (cache) {
    try {
      if (!lstatSync(cache).isDirectory()) throw new Error()
      cpSync(cache, join(cwd, '.m2repo'), { recursive: true, filter: p => {
        const entry = lstatSync(p)
        return entry.isDirectory() || entry.isFile() && !/\.(part|tmp|lock|lastUpdated)$/.test(p)
      } })
    } catch {
      return { reason: 'dependency_not_ready', fix: 'Check or unset WOTB_PREFLIGHT_MAVEN_CACHE' }
    }
  }
  return { env: { ...env, ...extra }, cache: cache ? 'copied' : 'empty' }
}

export function recordVersion(row, verify, out) {
  const log = stripVTControlCharacters(readFileSync(join(out, row.logPath), 'utf8'))
  const maven = log.match(/^Apache Maven (\S+)/m)?.[1]
  const [, java, home] = log.match(/^Java version: ([^,]+),.*runtime: (.+)$/m) || []
  const javac = home && join(home.trim(), 'bin', process.platform === 'win32' ? 'javac.exe' : 'javac')
  verify.maven.tools = { maven, java, home, javac: javac && existsSync(javac) ? javac : null }
  if (row.rawExitCode !== 0 || !/^3\.(?:9|[1-9]\d+)\.\d+$/.test(maven) ||
      !/^25(?:\.|$)/.test(java) || !verify.maven.tools.javac)
    Object.assign(row, { status: 'not_run', reasonCode: 'missing_tool',
      remediation: 'Check PATH and JAVA_HOME. Maven 3.9.x and JDK 25 with javac required.' })
}

export async function collectMaven(row, root, out, env, signal) {
  const file = 'surefire.json'
  const parsed = await execute(['python3', 'scripts/ci/preflight/surefire.py'], root, env,
    join(out, file), 30000, signal)
  row.artifactPaths.push(file)
  const evidence = parsed.rawExitCode === 0 ? JSON.parse(readFileSync(join(out, file), 'utf8')) :
    { gaps: ['Cannot read Surefire evidence. Check Python 3 and ' + file], failures: [] }
  Object.assign(row.maven, evidence)
  if (row.status === 'failed') {
    row.remediation = 'Inspect maven-verify.log and surefire.json for dependency, container, compilation, test or plugin failures'
  } else if (evidence.failures.length) {
    Object.assign(row, { status: 'failed', reasonCode: 'test_failure', remediation: 'Inspect failures in ' + file })
  } else if (evidence.gaps.length) {
    Object.assign(row, { status: 'not_run', reasonCode: 'coverage_unproven', remediation: evidence.gaps[0] + ' See ' + file })
  }
}
