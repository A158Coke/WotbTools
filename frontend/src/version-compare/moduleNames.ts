interface Module {
  stem?: string
  name_en?: string
  'name_zh-Hans'?: string
  guns?: Module[]
}

interface Vehicle {
  tankId: number
  turrets?: Module[]
  chassis?: Module[]
  engines?: Module[]
}

export type ModuleNames = Record<string, { en?: string; zh?: string }>

// Only share a title between the same tank, nation, module family and client stem.
// A second distinct title invalidates the fallback regardless of download order.
export class ComparisonModuleNames {
  private readonly titles = new Map<number, Map<string, { en: Set<string>; zh: Set<string> }>>()
  private readonly tokens = new Map<number, Map<string, Set<string>>>()

  clear() {
    this.titles.clear()
    this.tokens.clear()
  }

  collect(path: string, bytes: Uint8Array) {
    const nation = /\/research\/modules\/([a-z]+)\.json$/.exec(path)?.[1]
    if (!nation) return
    const doc = JSON.parse(new TextDecoder().decode(bytes)) as { tanks?: Record<string, Vehicle> }
    for (const tank of Object.values(doc.tanks || {})) {
      if (!Number.isSafeInteger(tank.tankId)) continue
      if (!this.titles.has(tank.tankId)) this.titles.set(tank.tankId, new Map())
      const names = this.titles.get(tank.tankId)!
      const add = (kind: string, module: Module) => {
        if (!module.stem) return
        const key = JSON.stringify([nation, kind, module.stem])
        const namesForKey = names.get(key) ?? { en: new Set<string>(), zh: new Set<string>() }
        // The actual localization key can differ from the stem (Hirschkäfer).
        if (module.name_en?.startsWith('#' + nation + '_vehicles:')) {
          if (!this.tokens.has(tank.tankId)) this.tokens.set(tank.tankId, new Map())
          const tokens = this.tokens.get(tank.tankId)!
          const token = kind + '/' + module.name_en
          if (!tokens.has(token)) tokens.set(token, new Set())
          tokens.get(token)!.add(key)
        }
        if (module.name_en && !module.name_en.startsWith('#')) namesForKey.en.add(module.name_en)
        const zh = module['name_zh-Hans']
        if (zh && !zh.startsWith('#')) namesForKey.zh.add(zh)
        names.set(key, namesForKey)
      }
      for (const engine of tank.engines || []) add('engines', engine)
      for (const chassis of tank.chassis || []) add('chassis', chassis)
      for (const turret of tank.turrets || []) {
        add('turret', turret)
        for (const gun of turret.guns || []) add('gun', gun)
      }
    }
  }

  forTank(id: number): ModuleNames | undefined {
    const result: ModuleNames = {}
    for (const [key, identities] of this.tokens.get(id) || []) {
      if (identities.size !== 1) continue
      const titles = this.titles.get(id)?.get([...identities][0])
      if (!titles) continue
      const zh = titles.zh.size === 1 ? [...titles.zh][0] : undefined
      const en = titles.en.size === 1 ? [...titles.en][0] : undefined
      if (zh || en) result[key] = { zh, en }
    }
    return Object.keys(result).length ? result : undefined
  }
}

export function displayModuleName(name: string, kind: string, names: ModuleNames | undefined, locale: string) {
  if (!names || !name.includes('#')) return name
  return name.replace(/#[a-z]+_vehicles:[^/:]+(?=:\d+$|$)/g, token => {
    const entry = names[kind + '/' + token]
    return (locale.startsWith('zh') && entry?.zh) || entry?.en || token
  })
}
