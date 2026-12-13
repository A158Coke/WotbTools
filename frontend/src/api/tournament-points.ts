import type { components, operations } from './generated/http-contract.js'
import {
  tournamentAuditValidator,
  tournamentConfigValidator,
  tournamentCsvImportPreviewValidator,
  tournamentDataSourceValidator,
  tournamentDayViewValidator,
  tournamentDefaultRulesValidator,
  tournamentEventValidator,
  tournamentHistoricalPreviewRequestValidator,
  tournamentHistoricalPreviewValidator,
  tournamentHistoricalStateValidator,
  tournamentRecognitionPermitValidator,
  tournamentRecognitionResultValidator,
  tournamentRuleSourceValidator,
  tournamentStandingsValidator,
} from './generated/validators/tournament-points.js'
import { optionalBearer } from './replay-capabilities.js'
import { ApiError, apiFetch, requireOk } from '../utils/http.js'
import { useAuth, tournamentAdminAllowed } from '../composables/useAuth.js'
import { Feature } from '../app/featureCapabilities.js'
import { useFeatureGate } from '../composables/useFeatureGate.js'
export { tournamentAdminAllowed } from '../composables/useAuth.js'

type Schemas = components['schemas']
export type TournamentEvent = Schemas['TournamentEvent']
export type TournamentConfig = Schemas['TournamentConfig']
export type TournamentDefaultRules = Schemas['TournamentDefaultRules']
export type TournamentRuleSource = Schemas['TournamentRuleSource']
export type TournamentDayView = Schemas['TournamentDayView']
export type TournamentStandings = Schemas['TournamentStandings']
export type TournamentIncomingGroup = Schemas['TournamentIncomingGroup']
export type TournamentDraftRequest = Schemas['TournamentDraftRequest']
export type TournamentRecognitionResult = Schemas['TournamentRecognitionResult']
export type TournamentAudit = Schemas['TournamentAudit']
export type TournamentRuleRequest = Schemas['TournamentRuleRequest']
export type TournamentCreateRequest = Schemas['TournamentCreateRequest']
export type TournamentHistoricalPreview = Schemas['TournamentHistoricalPreview']
export type TournamentHistoricalPreviewRequest = Schemas['TournamentHistoricalPreviewRequest']
export type TournamentHistoricalState = Schemas['TournamentHistoricalState']
export type TournamentCsvImportPreview = Schemas['TournamentCsvImportPreview']
export type TournamentDataSource = Schemas['TournamentDataSource']
type TournamentCsvImportOptions = Omit<NonNullable<operations['importTournamentCsv']['requestBody']>['content']['multipart/form-data'], 'file'>
export const TOURNAMENT_REGIONS: TournamentEvent['region'][] = ['CN', 'ASIA', 'NA', 'EU']
export const TOURNAMENT_SEASONS: TournamentEvent['season'][] = ['SPRING', 'SUMMER', 'AUTUMN', 'FIRE_CUP', 'WINTER']

const base = '/api/admin/tournaments'
const eventPath = (id: number) => `${base}/${id}`
const dayPath = (id: number, round: number, day: number) => `${eventPath(id)}/rounds/${round}/days/${day}`

function requireOnline() {
  if (!useFeatureGate().requireFeature(Feature.TOURNAMENT_POINTS)) {
    throw new ApiError({ errorCode: 'NETWORK_ERROR', retryable: true })
  }
}

type ValidatorFn = (value: unknown) => boolean

const TOURNAMENT_VALIDATORS: Partial<Record<keyof Schemas, ValidatorFn>> = {
  TournamentEvent: tournamentEventValidator,
  TournamentConfig: tournamentConfigValidator,
  TournamentStandings: tournamentStandingsValidator,
  TournamentDayView: tournamentDayViewValidator,
  TournamentDefaultRules: tournamentDefaultRulesValidator,
  TournamentRuleSource: tournamentRuleSourceValidator,
  TournamentAudit: tournamentAuditValidator,
  TournamentRecognitionPermit: tournamentRecognitionPermitValidator,
  TournamentRecognitionResult: tournamentRecognitionResultValidator,
  TournamentHistoricalPreview: tournamentHistoricalPreviewValidator,
  TournamentHistoricalPreviewRequest: tournamentHistoricalPreviewRequestValidator,
  TournamentHistoricalState: tournamentHistoricalStateValidator,
  TournamentCsvImportPreview: tournamentCsvImportPreviewValidator,
  TournamentDataSource: tournamentDataSourceValidator,
}

export function validateTournament<K extends keyof Schemas>(schema: K, data: unknown): Schemas[K] {
  const validate = TOURNAMENT_VALIDATORS[schema]
  if (!validate?.(data)) throw new ApiError({ errorCode: 'INVALID_RESPONSE', retryable: false })
  return data as Schemas[K]
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch (error) {
    if (error instanceof SyntaxError) throw new ApiError({ errorCode: 'INVALID_RESPONSE', retryable: false })
    throw error
  }
}

async function request(url: string, admin: boolean, options: RequestInit = {}): Promise<Response> {
  requireOnline()
  const auth = useAuth()
  const epoch = auth.authEpoch()
  if (admin && !tournamentAdminAllowed(auth)) throw new ApiError({ errorCode: 'AUTH_FORBIDDEN', status: 403 })
  const headers = admin ? await optionalBearer(auth) : {}
  if (admin && (!tournamentAdminAllowed(auth) || epoch !== auth.authEpoch())) {
    throw new ApiError({ errorCode: 'AUTH_FORBIDDEN', status: 403 })
  }
  requireOnline()
  const response = await requireOk(await apiFetch(url, { ...options, headers: { ...headers, ...options.headers } }))
  if (admin && (!tournamentAdminAllowed(auth) || epoch !== auth.authEpoch())) {
    throw new ApiError({ errorCode: 'REQUEST_ABORTED' })
  }
  return response
}

async function json<K extends keyof Schemas>(url: string, schema: K, admin = true, options: RequestInit = {}): Promise<Schemas[K]> {
  return validateTournament(schema, await readJson(await request(url, admin, options)))
}
function body(method: string, value: unknown, signal?: AbortSignal): RequestInit {
  return { method, body: JSON.stringify(value), headers: { 'Content-Type': 'application/json' }, signal }
}
export async function listTournamentEvents(admin = false, signal?: AbortSignal): Promise<TournamentEvent[]> {
  const value: unknown = await readJson(await request(admin ? base : '/api/tournaments', admin, { signal }))
  if (!Array.isArray(value)) throw new ApiError({ errorCode: 'INVALID_RESPONSE' })
  return value.map(event => validateTournament('TournamentEvent', event))
}
export const getTournamentStandings = (id: number, signal?: AbortSignal) => json(`/api/tournaments/${id}/standings`, 'TournamentStandings', false, { signal })
export async function getTournamentDataSource(id: number, signal?: AbortSignal): Promise<TournamentDataSource | null> {
  const response = await request('/api/tournaments', false, { signal })
  if (response.headers.get('X-Tournament-Csv-Import') !== '1') return null
  return json(`/api/tournaments/${id}/data-source`, 'TournamentDataSource', false, { signal })
}
export const getTournamentConfig = (id: number, signal?: AbortSignal) => json(eventPath(id), 'TournamentConfig', true, { signal })
export async function supportsTournamentCsvImport(signal?: AbortSignal): Promise<boolean> {
  const response = await request(base, true, { method: 'HEAD', signal })
  return response.headers.get('X-Tournament-Csv-Import') === '1'
}
async function supportsTournamentDefaultRules(signal?: AbortSignal): Promise<boolean> {
  const response = await request(base, true, { method: 'HEAD', signal })
  return response.headers.get('X-Tournament-Default-Rules') === '1'
}
export async function getTournamentDefaultRules(signal?: AbortSignal): Promise<TournamentDefaultRules | null> {
  if (!await supportsTournamentDefaultRules(signal)) return null
  try { return await json(`${base}/rules/default`, 'TournamentDefaultRules', true, { signal }) }
  catch (error) {
    if (error instanceof ApiError && error.status === 404) return null
    throw error
  }
}
export async function getTournamentRuleSource(id: number, signal?: AbortSignal): Promise<TournamentRuleSource | null> {
  if (!await supportsTournamentDefaultRules(signal)) return null
  try { return await json(`${eventPath(id)}/rule-source`, 'TournamentRuleSource', true, { signal }) }
  catch (error) {
    if (error instanceof ApiError && error.status === 404) return null
    throw error
  }
}
export const setTournamentDefaultRules = (value: Schemas['TournamentSetDefaultRulesRequest'], signal?: AbortSignal) => json(`${base}/rules/default`, 'TournamentDefaultRules', true, body('PUT', value, signal))
export const clearTournamentDefaultRules = (value: Schemas['TournamentClearDefaultRulesRequest'], signal?: AbortSignal) => json(`${base}/rules/default`, 'TournamentDefaultRules', true, body('DELETE', value, signal))
export const saveTournamentDefaultConfiguration = (value: Schemas['TournamentDefaultConfigurationRequest'], signal?: AbortSignal) => json(`${base}/rules/default/configuration`, 'TournamentDefaultRules', true, body('PUT', value, signal))
export const createTournament = (value: Schemas['TournamentCreateRequest'], signal?: AbortSignal) => json(base, 'TournamentConfig', true, body('POST', value, signal))
export const updateTournament = (id: number, value: Schemas['TournamentUpdateRequest'], signal?: AbortSignal) => json(eventPath(id), 'TournamentConfig', true, body('PUT', value, signal))
export const saveTournamentRules = (id: number, round: number, value: TournamentRuleRequest, signal?: AbortSignal) => json(`${eventPath(id)}/rounds/${round}`, 'TournamentConfig', true, body('PUT', value, signal))
export const getTournamentDay = (id: number, round: number, day: number, signal?: AbortSignal, includeCanonicalStandings = false) =>
  json(`${dayPath(id, round, day)}${includeCanonicalStandings ? '?includeCanonicalStandings=true' : ''}`, 'TournamentDayView', true, { signal })
export const setTournamentExpectedGroups = (id: number, round: number, day: number, value: Schemas['TournamentExpectedGroupsRequest'], signal?: AbortSignal) => json(`${dayPath(id, round, day)}/expected-groups`, 'TournamentDayView', true, body('PUT', value, signal))
export const previewTournamentDay = (id: number, round: number, day: number, value: TournamentDraftRequest, signal?: AbortSignal) => json(`${dayPath(id, round, day)}/preview`, 'TournamentDayView', true, body('POST', value, signal))
export const saveTournamentDraft = (id: number, round: number, day: number, value: TournamentDraftRequest, signal?: AbortSignal) => json(`${dayPath(id, round, day)}/draft`, 'TournamentDayView', true, body('PUT', value, signal))
export const finalizeTournamentDay = (id: number, round: number, day: number, value: Schemas['TournamentFinalizeRequest'], signal?: AbortSignal) => json(`${dayPath(id, round, day)}/finalize`, 'TournamentDayView', true, body('POST', value, signal))
export const startTournamentCorrection = (id: number, round: number, day: number, value: Schemas['TournamentCorrectionRequest'], signal?: AbortSignal) => json(`${dayPath(id, round, day)}/correction`, 'TournamentDayView', true, body('POST', value, signal))
export const discardTournamentDraft = (id: number, round: number, day: number, value: Schemas['TournamentVersions'], signal?: AbortSignal) => json(`${dayPath(id, round, day)}/draft`, 'TournamentDayView', true, body('DELETE', value, signal))
export const clearTournamentPoints = (id: number, value: Schemas['TournamentClearRequest'], signal?: AbortSignal) => json(`${eventPath(id)}/clear-points`, 'TournamentStandings', true, body('POST', value, signal))
export const previewTournamentHistoricalImport = (id: number, value: TournamentHistoricalPreviewRequest, signal?: AbortSignal) => json(`${eventPath(id)}/historical-import/preview`, 'TournamentHistoricalPreview', true, body('POST', value, signal))
export const importTournamentHistorical = (id: number, value: Schemas['TournamentHistoricalImportRequest'], signal?: AbortSignal) => json(`${eventPath(id)}/historical-import`, 'TournamentHistoricalPreview', true, body('POST', value, signal))
export function previewTournamentCsvImport(id: number, file: File, expectedEventVersion: number, signal?: AbortSignal): Promise<TournamentCsvImportPreview> {
  const data = new FormData()
  data.append('file', file)
  data.append('expectedEventVersion', String(expectedEventVersion))
  return json(`${eventPath(id)}/csv-import/preview`, 'TournamentCsvImportPreview', true, { method: 'POST', body: data, signal })
}
export function importTournamentCsv(id: number, file: File, value: TournamentCsvImportOptions, signal?: AbortSignal): Promise<TournamentCsvImportPreview> {
  const data = new FormData()
  data.append('file', file)
  for (const key of ['expectedEventVersion', 'sourceSha256', 'confirm', 'idempotencyKey'] as const) data.append(key, String(value[key]))
  return json(`${eventPath(id)}/csv-import`, 'TournamentCsvImportPreview', true, { method: 'POST', body: data, signal })
}
export async function getTournamentHistoricalState(id: number, round: number, day: number, signal?: AbortSignal): Promise<TournamentHistoricalState | null> {
  try {
    return await json(`${eventPath(id)}/historical-import?roundNumber=${round}&dayNumber=${day}`, 'TournamentHistoricalState', true, { signal })
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null
    throw error
  }
}
export async function deleteTournament(id: number, value: Schemas['TournamentDeleteRequest'], signal?: AbortSignal) {
  await request(eventPath(id), true, body('DELETE', value, signal))
}
export async function getTournamentAudit(id: number, signal?: AbortSignal): Promise<TournamentAudit[]> {
  const value: unknown = await readJson(await request(`${eventPath(id)}/audit`, true, { signal }))
  if (!Array.isArray(value)) throw new ApiError({ errorCode: 'INVALID_RESPONSE' })
  return value.map(entry => validateTournament('TournamentAudit', entry))
}
export async function getTournamentEvidence(id: number, evidenceId: string, signal?: AbortSignal): Promise<Blob> {
  return (await request(`${eventPath(id)}/evidence/${encodeURIComponent(evidenceId)}`, true, { signal })).blob()
}
export async function recognizeTournamentImage(id: number, round: number, day: number, versions: Schemas['TournamentDraftRequest'], file: File, signal?: AbortSignal) {
  const permitBody = new FormData()
  permitBody.append('image', file)
  for (const key of ['expectedEventVersion', 'expectedDayVersion', 'expectedRulesVersion'] as const) permitBody.append(key, String(versions[key]))
  const permit = await json(`${dayPath(id, round, day)}/recognition-permits`, 'TournamentRecognitionPermit', true, { method: 'POST', body: permitBody, signal })
  const imageBody = new FormData()
  imageBody.append('image', file)
  imageBody.append('permit', permit.permit)
  const result = await json('/api/ai/tournament-groups/recognize', 'TournamentRecognitionResult', true, { method: 'POST', body: imageBody, signal })
  if (result.imageHash !== permit.imageHash) throw new ApiError({ errorCode: 'INVALID_RESPONSE' })
  return { result, evidenceId: permit.evidenceId }
}
