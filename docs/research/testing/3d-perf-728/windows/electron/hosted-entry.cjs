const { app } = require('electron')
const { start } = require('./hosted.cjs')

Promise.resolve().then(() => start()).then(({ onlineReady }) => onlineReady).catch(error => {
  console.error(error.message)
  app.exit(1)
})
