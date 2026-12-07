import heroAdmin from '../assets/theme/hero-admin.webp'
import heroCommunity from '../assets/theme/hero-community.webp'
import heroDocs from '../assets/theme/hero-docs.webp'
import heroEvents from '../assets/theme/hero-events.webp'
import heroHof from '../assets/theme/hero-hof.webp'
import heroMaps from '../assets/theme/hero-maps.webp'
import heroMark3 from '../assets/theme/hero-mark3.webp'
import heroProfile from '../assets/theme/hero-profile.webp'
import heroReplay from '../assets/theme/hero-replay.webp'
import heroTankopedia from '../assets/theme/hero-tankopedia.webp'

export const SECTION_HERO_IDS = [
  'hof',
  'mark3',
  'replay',
  'tankopedia',
  'maps',
  'events',
  'community',
  'profile',
  'docs',
  'admin',
] as const

export type SectionHeroId = (typeof SECTION_HERO_IDS)[number]

type HeroViewBox = readonly [x: number, y: number, width: number, height: number]
type HeroSourceSize = readonly [width: number, height: number]

interface CoverArtwork {
  sourceSize: HeroSourceSize
  safeViewBox?: HeroViewBox
}

interface SectionHero {
  image: string
  position: string
  mobilePosition: string
  compactPosition?: string
  coverPosition?: string
  coverMobilePosition?: string
  coverArtwork: CoverArtwork
}

const HERO_SOURCE_SIZE: HeroSourceSize = [2400, 1351]

export const SECTION_HEROES: Record<SectionHeroId, SectionHero> = {
  hof: {
    image: heroHof, position: 'center 45%', mobilePosition: '22% center', coverMobilePosition: '75% center',
    coverArtwork: { sourceSize: HERO_SOURCE_SIZE, safeViewBox: [790, 350, 1610, 760] },
  },
  mark3: {
    image: heroMark3, position: 'center 45%', mobilePosition: '18% center', coverMobilePosition: '75% center',
    coverArtwork: { sourceSize: HERO_SOURCE_SIZE, safeViewBox: [480, 250, 1920, 820] },
  },
  replay: {
    image: heroReplay, position: 'center 48%', mobilePosition: '45% center', compactPosition: 'center 50%',
    coverArtwork: { sourceSize: HERO_SOURCE_SIZE, safeViewBox: [610, 320, 1790, 760] },
  },
  tankopedia: {
    image: heroTankopedia, position: 'center 45%', mobilePosition: '18% center', coverPosition: 'center 64%', coverMobilePosition: '75% center',
    coverArtwork: { sourceSize: HERO_SOURCE_SIZE, safeViewBox: [800, 340, 1600, 860] },
  },
  maps: {
    image: heroMaps, position: 'center 45%', mobilePosition: '22% center',
    coverArtwork: { sourceSize: HERO_SOURCE_SIZE },
  },
  events: {
    image: heroEvents, position: 'center 45%', mobilePosition: '40% center', coverPosition: 'center 55%', coverMobilePosition: '65% center',
    coverArtwork: { sourceSize: HERO_SOURCE_SIZE, safeViewBox: [700, 380, 1700, 720] },
  },
  community: {
    image: heroCommunity, position: 'center 45%', mobilePosition: '45% center',
    coverArtwork: { sourceSize: HERO_SOURCE_SIZE, safeViewBox: [540, 240, 1860, 720] },
  },
  profile: {
    image: heroProfile, position: 'center 45%', mobilePosition: '45% center',
    coverArtwork: { sourceSize: HERO_SOURCE_SIZE, safeViewBox: [480, 240, 1920, 780] },
  },
  docs: {
    image: heroDocs, position: 'center 45%', mobilePosition: '42% center',
    coverArtwork: { sourceSize: HERO_SOURCE_SIZE, safeViewBox: [720, 300, 1680, 800] },
  },
  admin: {
    image: heroAdmin, position: 'center 45%', mobilePosition: '40% center',
    coverArtwork: { sourceSize: HERO_SOURCE_SIZE },
  },
}

export function sectionHeroViewBox({ sourceSize, safeViewBox }: CoverArtwork): HeroViewBox | null {
  const [width, height] = sourceSize
  if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) return null

  if (safeViewBox?.every(Number.isFinite)) {
    const [x, y, boxWidth, boxHeight] = safeViewBox
    if (x >= 0 && y >= 0 && boxWidth > 0 && boxHeight > 0 && x + boxWidth <= width && y + boxHeight <= height) {
      return safeViewBox
    }
  }

  return [0, 0, width, height]
}

export function sectionHeroStyle(section: SectionHeroId): Record<string, string> {
  const hero = SECTION_HEROES[section]
  return {
    '--hero-image': `url("${hero.image}")`,
    '--hero-pos': hero.position,
    '--hero-pos-mobile': hero.mobilePosition,
    ...(hero.compactPosition ? { '--hero-pos-compact': hero.compactPosition } : {}),
    ...(hero.coverPosition ? { '--hero-pos-cover': hero.coverPosition } : {}),
    ...(hero.coverMobilePosition ? { '--hero-pos-cover-mobile': hero.coverMobilePosition } : {}),
  }
}
