const { createHash } = require('node:crypto')
const { existsSync, readFileSync } = require('node:fs')
const { join } = require('node:path')

const icon = join(__dirname, 'ui', 'icon.png')
const mark = existsSync(icon) ? '<img alt="" width="42" height="42" src="data:image/png;base64,' +
  readFileSync(icon).toString('base64') + '">' : ''
const style = `
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:22px;background:radial-gradient(ellipse at top,#42321c,transparent 65%),#17140f;color:#faf6ed;font:16px/1.7 "Segoe UI","Microsoft YaHei",sans-serif}
main{width:min(100%,520px);padding:clamp(24px,6vw,44px);border:1px solid #675535;border-top:4px solid #ffca48;border-radius:18px;background:#251f16;box-shadow:0 20px 72px #0006}
header{display:flex;align-items:center;gap:12px;font-size:21px;font-weight:700}
h1{font-size:clamp(25px,5vw,34px);line-height:1.35;margin:32px 0 12px}
p{margin:0;color:#ded5c3}
aside{margin:24px 0;padding:16px;border-radius:10px;background:#362c1c}
strong{display:block;color:#ffd267;margin-bottom:6px}
kbd{font:inherit;white-space:nowrap;padding:1px 5px;border:1px solid #91764a;border-radius:4px}
footer{color:#c7bba5;font-size:14px}`
const policy = "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; img-src data:; style-src 'sha256-" +
  createHash('sha256').update(style).digest('base64') + "'"

const copy = {
  login: ['已收到授权', '请回到 WoTBTools 查看登录结果。桌面端核对账号后，会显示你的登录身份。'],
  logout: ['已收到登出回执', '请回到 WoTBTools 确认账号已退出。'],
  denied: ['授权未完成', '如果仍想登录，请回到 WoTBTools 重新选择登录方式。'],
  invalid: ['此页面已失效', '请回到 WoTBTools 查看当前状态。如需登录，请从应用重新发起。'],
}

function respond(res, kind) {
  const [title, message] = copy[kind]
  res.writeHead(kind === 'invalid' ? 400 : 200, {
    'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': policy,
    'X-Content-Type-Options': 'nosniff', Connection: 'close',
  })
  res.end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · WoTBTools</title>
<style>${style}</style><main><header>${mark}WoTBTools</header><h1>${title}</h1><p>${message}</p>
<aside><strong>返回桌面应用</strong>点击任务栏中的 WoTBTools 图标，或按 <kbd>Alt</kbd> + <kbd>Tab</kbd> 切回刚才的窗口。</aside>
<footer>现在可以关闭此标签页，无需再次打开应用。</footer></main></html>`)
}
module.exports = { respond }
