import Ajv2020 from 'ajv/dist/2020.js'
import addFormats from 'ajv-formats'
import standaloneCode from 'ajv/dist/standalone/index.js'
import { _ } from 'ajv/dist/compile/codegen/index.js'
import { mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises'
import SwaggerParser from '@apidevtools/swagger-parser'
import { fileURLToPath } from 'node:url'

const input = new URL('../../contracts/http/openapi.yaml', import.meta.url)
const output = new URL('../src/api/generated/playback-v2.schema.ts', import.meta.url)
const errorCodesOutput = new URL('../src/api/generated/api-error-codes.ts', import.meta.url)
const document = await SwaggerParser.bundle(fileURLToPath(input))
const components = document.components?.schemas || {}

function rewriteRefs(value) {
  if (Array.isArray(value)) return value.map(rewriteRefs)
  if (!value || typeof value !== 'object') return value
  const copy = {}
  for (const [key, child] of Object.entries(value)) {
    copy[key] = typeof child === 'string' && child.startsWith('#/components/schemas/')
      ? child.replace('#/components/schemas/', '#/$defs/')
      : rewriteRefs(child)
  }
  return copy
}

const schema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $ref: '#/$defs/BattlePlaybackDataset',
  $defs: Object.fromEntries(Object.entries(components).map(([name, value]) => [name, rewriteRefs(value)])),
}
const source = `// GENERATED FILE - DO NOT EDIT MANUALLY. Source: contracts/http/openapi.yaml\nexport default ${JSON.stringify(schema, null, 2)} as const\n`
await writeFile(output, source, 'utf8')
const errorCodes = components.ApiErrorCode?.enum || []
await writeFile(errorCodesOutput,
  `// GENERATED FILE - DO NOT EDIT MANUALLY. Source: contracts/http/openapi.yaml\nexport const API_ERROR_CODES = ${JSON.stringify(errorCodes)} as const\n`,
  'utf8')

function responseDefinitions(root) {
  const definitions = {}
  function add(name) {
    if (name in definitions) return
    const value = rewriteRefs(components[name])
    definitions[name] = value
    function visit(node) {
      if (!node || typeof node !== 'object') return
      for (const [key, child] of Object.entries(node)) {
        if (key === '$ref' && typeof child === 'string' && child.startsWith('#/$defs/')) add(child.slice('#/$defs/'.length))
        else visit(child)
      }
    }
    visit(value)
  }
  add(root)
  return definitions
}

// Split compiled standalone validators by feature domain so Rollup can co-locate
// each domain's Ajv code with its lazy-loaded route instead of hoisting all ~1 MB
// into the startup router chunk, while contract-validators.js stays a pure barrel.
const VALIDATOR_GROUPS = {
  core: [
    { exportName: 'apiErrorValidator', id: 'api-error', schemaId: 'wotb-api-error', schemaName: 'ApiError' },
    'BackendHealth', 'BattleDataRequest', 'CreateSiteFeedbackResponse',
    'OnboardingReceipt', 'SaveOnboardingReceipt',
    'RecommendationCategory', 'SiteFeedbackUnreadCount', 'UserProfile',
  ],
  playback: [
    { exportName: 'validator', id: 'playback', schemaId: 'wotb-playback', schemaName: 'BattlePlaybackDataset' },
  ],
  creators: [
    'CreatorLevel', 'CreatorNameRequest',
    'RecommendationType', 'RecommendationCard', 'RecommendationDetail',
    'RecommendationSaveRequest', 'RecommendationCategoryRequest', 'RecommendationMetadata',
  ],
  'site-feedback': [
    'AdminSiteFeedbackPage', 'AdminSiteFeedbackDetail',
    'MySiteFeedbackPage', 'MySiteFeedbackThread', 'SiteFeedbackReply',
  ],
  admin: [
    'BattleDataAdminSummary', 'BattleDataAdminPage', 'BattleDataAdminDetail',
    'AdminUserPage', 'AdminUserDetail', 'DeleteUsersResponse',
    'CreateAiReviewFeedbackResponse', 'AdminAiReviewFeedbackPage', 'AdminAiReviewFeedbackDetail',
  ],
  'hall-of-fame': [
    'HallOfFamePage', 'HallOfFameRecord', 'PersonalHallOfFameRecord',
    'HofVehicleOption', 'HofAdminPage', 'HofAdminAuditPage',
    'Mark3CreateResult', 'Mark3SubmissionSummary', 'Mark3UserStatus', 'Mark3LeaderboardPage',
    'Mark3AdminPage', 'Mark3AdminDetail', 'Mark3ReplayEvidence', 'HofUploadResponse',
    'HundredLeaderboardPage', 'HundredCreateResult', 'HundredSubmissionSummary', 'HundredUserStatus',
    'HundredAdminPage', 'HundredAdminDetail', 'HundredReplayEvidence', 'BulkDeleteResult',
  ],
  'tournament-points': [
    'TournamentEvent', 'TournamentConfig', 'TournamentStandings', 'TournamentDayView',
    'TournamentDefaultRules', 'TournamentRuleSource',
    'TournamentAudit', 'TournamentRecognitionPermit', 'TournamentRecognitionResult',
    'TournamentHistoricalPreview', 'TournamentHistoricalPreviewRequest', 'TournamentHistoricalState',
    'TournamentCsvImportPreview', 'TournamentDataSource',
  ],
  'league-broadcasts': [
    'BroadcastSeason', 'BroadcastCategory', 'BroadcastReplay', 'BroadcastNode', 'BroadcastIndex',
    'BroadcastSeasonView', 'BroadcastSeasonContents', 'BroadcastTimedCategoryView',
    'BroadcastTimedReplaySave', 'BroadcastDeletionPreview', 'BroadcastSeasonCreate',
    'BroadcastSeasonUpdate', 'BroadcastCategoryCreate', 'BroadcastNodeCreate', 'BroadcastReplaySave',
  ],
}

function compileValidatorGroup(entries) {
  // Compile once at generation time: WebView CSP never needs runtime eval/new Function.
  const ajv = new Ajv2020({ allErrors: true, strict: false, code: { source: true, esm: true, formats: _`formats` } })
  addFormats(ajv)
  const groupExports = {}
  for (const entry of entries) {
    const spec = typeof entry === 'string'
      ? {
          exportName: `${entry[0].toLowerCase()}${entry.slice(1)}Validator`,
          id: `tournament-${entry}`,
          schemaId: `tournament-${entry}`,
          schemaName: entry,
        }
      : entry
    if (!components[spec.schemaName]) continue
    ajv.addSchema({
      $schema: schema.$schema,
      $id: spec.schemaId,
      $ref: `#/$defs/${spec.schemaName}`,
      $defs: responseDefinitions(spec.schemaName),
    }, spec.id)
    groupExports[spec.exportName] = spec.id
  }
  // Ajv's ESM mode still emits a CommonJS reference for its Unicode length helper.
  // Keep the generated module loadable directly in browsers and Android's strict CSP.
  const code = standaloneCode(ajv, groupExports)
    .replaceAll('require("ajv/dist/runtime/ucs2length").default', 'ucs2length')
    .replaceAll('require("ajv/dist/runtime/equal").default', 'equal')
  if (/\brequire\s*\(/.test(code)) {
    throw new Error('Generated validator contains an unmapped CommonJS runtime helper')
  }
  const imports = ['// GENERATED FILE - DO NOT EDIT MANUALLY. Source: contracts/http/openapi.yaml']
  if (/\bformats\b/.test(code)) imports.push("import { fullFormats as formats } from 'ajv-formats/dist/formats.js';")
  // Node native ESM and Vite interoperate differently with these CJS default exports.
  if (/\bucs2length\b/.test(code)) {
    imports.push("import unicodeLengthModule from 'ajv/dist/runtime/ucs2length.js';")
    imports.push('const ucs2length = unicodeLengthModule.default ?? unicodeLengthModule;')
  }
  if (/\bequal\b/.test(code)) {
    imports.push("import equalModule from 'ajv/dist/runtime/equal.js';")
    imports.push('const equal = equalModule.default ?? equalModule;')
  }
  return {
    exportNames: Object.keys(groupExports),
    source: `${imports.join('\n')}\n${code}\n`,
  }
}

const validatorsDir = new URL('../src/api/generated/validators/', import.meta.url)
await mkdir(validatorsDir, { recursive: true })
const expectedFiles = new Set(Object.keys(VALIDATOR_GROUPS).map(name => `${name}.js`))
for (const existing of await readdir(validatorsDir)) {
  if (existing.endsWith('.js') && !expectedFiles.has(existing)) {
    await unlink(new URL(existing, validatorsDir))
  }
}
const barrelLines = ['// GENERATED FILE - DO NOT EDIT MANUALLY. Source: contracts/http/openapi.yaml']
for (const [groupName, entries] of Object.entries(VALIDATOR_GROUPS)) {
  const { exportNames, source: groupSource } = compileValidatorGroup(entries)
  await writeFile(new URL(`${groupName}.js`, validatorsDir), groupSource, 'utf8')
  if (exportNames.length > 0) {
    barrelLines.push(`export { ${exportNames.join(', ')} } from './validators/${groupName}.js';`)
  }
}
await writeFile(new URL('../src/api/generated/contract-validators.js', import.meta.url), `${barrelLines.join('\n')}\n`, 'utf8')

// contracts/android-native-bridge.json → TS。响应类型只作消费方 guard 的收窄目标，不能当 transport 的断言。
const bridgeContract = JSON.parse(await readFile(new URL('../../contracts/android-native-bridge.json', import.meta.url), 'utf8'))

function bridgeFields(fields, indent) {
  const pad = ' '.repeat(indent)
  const lines = Object.entries(fields).map(([name, spec]) =>
    `${pad}  ${name}${spec.required === false ? '?' : ''}: ${bridgeType(spec, indent + 2)}`)
  return lines.length ? `{\n${lines.join('\n')}\n${pad}}` : 'Record<string, never>'
}

function bridgeBaseType(spec, indent) {
  switch (spec.type) {
    case 'string': return spec.enum ? spec.enum.map(value => `'${value}'`).join(' | ') : 'string'
    case 'integer': return 'number'
    case 'boolean': return 'boolean'
    case 'string[]': return 'string[]'
    case 'object': return spec.fields ? bridgeFields(spec.fields, indent) : 'Record<string, unknown>'
    case 'object[]': return `Array<${bridgeFields(spec.fields, indent)}>`
    default: throw new Error(`Unsupported Native Bridge contract type: ${spec.type}`)
  }
}

function bridgeType(spec, indent) {
  const type = bridgeBaseType(spec, indent)
  return spec.nullable ? `${type} | null` : type
}

const bridgeMethods = Object.entries(bridgeContract.methods).map(([name, method]) => [
  `  ${name}: {`,
  `    request: ${bridgeFields(method.request.fields, 4)}`,
  `    response: ${bridgeType(method.response, 4)}`,
  '  }',
].join('\n'))
await writeFile(new URL('../src/api/generated/android-native-bridge.ts', import.meta.url), [
  '// GENERATED FILE - DO NOT EDIT MANUALLY. Source: contracts/android-native-bridge.json',
  `export type NativeBridgeCapability = ${bridgeContract.capabilities.map(value => `'${value}'`).join(' | ')}`,
  '',
  'export interface NativeBridgeMethods {',
  ...bridgeMethods,
  '}',
  '',
  'export type NativeBridgeMethod = keyof NativeBridgeMethods',
  "export type NativeBridgeRequest<M extends NativeBridgeMethod> = NativeBridgeMethods[M]['request']",
  "export type NativeBridgeResponse<M extends NativeBridgeMethod> = NativeBridgeMethods[M]['response']",
  '',
].join('\n'), 'utf8')
