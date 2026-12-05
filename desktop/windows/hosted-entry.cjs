const { app } = require('electron')
const { start } = require('./hosted.cjs')

Promise.resolve().then(() => {
  const desktop = require('./package.json').windowsLogin === true ? require('./desktop-config.cjs').production : null
  return start({ desktop })
}).then(({ onlineReady }) => onlineReady).catch(error => {
  console.error(error.message)
  app.exit(1)
})
