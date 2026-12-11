export const TOP_ARMOR_CONFIG = 'top'

export const armorTankSetupQuery = {
  target: { config: 'config', clear: ['config', 'engine', 'track', 'dev', 'abilities'], upgrade: 'upgrade' },
  shooter: { config: 'scfg', clear: ['scfg', 'sengine', 'strack', 'sdev', 'sabilities', 'shell'], upgrade: 'supgrade' },
} as const

export type ArmorTankSide = keyof typeof armorTankSetupQuery
