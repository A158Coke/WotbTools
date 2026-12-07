import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { ADMIN_NAV, ALLOWED_VIEWS } from '../../src/app/navigation.js'

export const heroPages = [
  { component: 'ReplayWorkspace', section: 'replay', views: ['replay', 'ai-review', 'battle-playback', 'agent-replay', 'agent-events', 'agent-shots'], screenshot: true },
  { component: 'AgentTankopedia', section: 'tankopedia', views: ['agent-tankopedia'], screenshot: true, ultrawide: true },
  { component: 'MapPreviewPage', section: 'maps', views: ['map-preview'], screenshot: true },
  { component: 'HofSingleBoard', section: 'hof', views: ['hof'], screenshot: true, ultrawide: true },
  { component: 'HofHundredBoard', section: 'hof', views: ['hof&tab=hundred'] },
  { component: 'HofMark3Board', section: 'mark3', views: ['hof&tab=mark3'], screenshot: true, ultrawide: true },
  { component: 'LeagueBroadcastsPage', section: 'events', views: ['league-broadcasts'] },
  { component: 'TournamentPointsPage', section: 'events', views: ['tournament-points'], screenshot: true, ultrawide: true },
  { component: 'CreatorsPage', section: 'community', views: ['recommendations', 'creators', 'recommended-videos'], screenshot: true },
  { component: 'ProfilePage', repairedHeight: true, section: 'profile', views: ['profile'], auth: 'member', ready: '.profile-left .info-value', screenshot: true },
  { component: 'AndroidDownloadPage', repairedHeight: true, section: 'community', views: ['android'], paths: ['/download', '/download/', '/download/android'], ready: '[data-testid=android-download-link]' },
  { component: 'AdminUsersPage', repairedHeight: true, section: 'admin', views: ['admin-users'], auth: 'admin', ready: '[data-testid=admin-row-open]', screenshot: true },
  { component: 'AdminAiReviewFeedbackPage', repairedHeight: true, section: 'admin', views: ['admin-ai-review-feedback'], auth: 'admin', ready: '[data-testid=feedback-row-open]', screenshot: true },
  { component: 'AdminSiteFeedbackPage', repairedHeight: true, section: 'admin', views: ['admin-site-feedback'], auth: 'admin', ready: '[data-testid=feedback-row-open]', screenshot: true },
  { component: 'HoFAdminPage', repairedHeight: true, section: 'admin', views: ['hof-admin'], auth: 'admin', ready: '.hof-admin-tabs' },
  { component: 'BattleDataAdminPage', section: 'admin', views: ['admin-battle-data'], auth: 'admin', ready: '[data-testid=battle-row-open]' },
  { component: 'TournamentPointsConfigPage', section: 'admin', views: ['tournament-points-config'], auth: 'admin', ready: '[data-testid=event-compact]' },
  { component: 'TournamentPointsAdminPage', section: 'admin', views: ['tournament-points-admin'], auth: 'admin', ready: '[data-testid=tournament-admin-more]' },
  { component: 'CreatorsConfigPage', section: 'admin', views: ['creators-config'], auth: 'admin', ready: '[data-testid=creator-new-category]' },
  { component: 'MorePage', section: 'community', views: ['more'] },
  { component: 'ContactPage', section: 'community', views: ['contact'] },
  { component: 'SponsorPage', section: 'community', views: ['sponsor'], paths: ['/sponsor'] },
  { component: 'MarkdownDocPage', section: 'docs', views: ['history', 'technical-evolution', 'rating-docs'], screenshot: true },
]

export const homeView = 'home'
const utilityViews = ['agent-version-diff', 'agent-techtree', 'agent-mobility', 'agent-armor']
// Conditional states: tank detail, selected map, immersive/landscape-blocked replay, inactive Hall of Fame board.
// Download variants without a shared cover: /download/windows and the host-provided download button.

export async function assertHeroCoverage() {
  const root = new URL('../../src/', import.meta.url)
  const vueFiles = (await readdir(root, { recursive: true })).filter(path => path.endsWith('.vue'))
  const calls = []
  for (const path of vueFiles) {
    const source = await readFile(new URL(path.replaceAll('\\', '/'), root), 'utf8')
    for (const [tag] of source.matchAll(/<ShowcaseHero\b[^>]*>/g)) {
      const section = tag.match(/\ssection="([^"]+)"/)?.[1]
      assert.ok(section, path + ' must declare its section')
      calls.push([path.split(/[\\/]/).at(-1).replace(/\.vue$/, ''), section].join(':'))
    }
  }
  assert.deepEqual(calls.sort(), heroPages.map(({ component, section }) => component + ':' + section).sort(), 'update the Hero inventory when consumers change')
  const views = heroPages.flatMap(entry => entry.views.map(view => view.split('&')[0]))
  assert.deepEqual([...new Set([...views, homeView, ...utilityViews])].sort(), [...ALLOWED_VIEWS].sort(), 'classify every view')
  assert.deepEqual(heroPages.filter(entry => entry.auth === 'admin').flatMap(entry => entry.views).sort(),
    ADMIN_NAV.map(entry => entry.view).sort(), 'exercise every admin view with the fixture')
}
