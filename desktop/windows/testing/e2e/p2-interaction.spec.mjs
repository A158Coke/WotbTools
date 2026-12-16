import { test } from '@playwright/test'
import { readJson } from '../config.mjs'
import { withElectron } from './electron.fixture.mjs'
import { suites } from './suites.mjs'

const { interaction, task } = readJson(process.env.WOTB_E2E_TASK)
test(interaction.name, async () => withElectron(suites[task.scenario].perform))
