export const armorTankSetupQuery = {
  target: { clear: ['config', 'engine', 'track', 'dev', 'abilities'], upgrade: 'upgrade' },
  shooter: { clear: ['scfg', 'sengine', 'strack', 'sdev', 'sabilities', 'shell'], upgrade: 'supgrade' },
} as const

export type ArmorTankSide = keyof typeof armorTankSetupQuery
