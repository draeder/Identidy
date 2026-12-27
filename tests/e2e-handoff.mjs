// Signing in to the Console through id.peer.ooo, on this machine only: a private relay on 127.0.0.1:18812,
// a storage server, the accounts from e2e-accounts.mjs (make), this page from `npx vite --port 5173 --host
// 127.0.0.1`, and the Console built and served by `vite preview` on 127.0.0.1:5174 (CONSOLE=<its address>).
//   CONSOLE=https://127.0.0.1:5174/ node tests/e2e-handoff.mjs   (needs puppeteer-core)
const RELAY = 'ws://127.0.0.1:18812/ws'
const ID = `http://127.0.0.1:5173/?relay=${RELAY}`
const CONSOLE = `${process.env.CONSOLE || 'https://127.0.0.1:5174/'}?signal=${encodeURIComponent(RELAY)}&id=${encodeURIComponent(ID)}`
const t0 = Date.now(); const log = (m) => console.log(((Date.now() - t0) / 1000).toFixed(1) + 's', m)
let ok = true
const check = (cond, msg) => { console.log(`${cond ? 'ok' : 'FAIL'} - ${msg}`); if (!cond) ok = false }

const { default: puppeteer } = await import('puppeteer-core')
const browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--no-proxy-server', '--ignore-certificate-errors'] })
const page = await browser.newPage()
page.on('console', (m) => { if (m.type() === 'error' && !/unload|WebSocket|ERR_|Failed to load/.test(m.text())) console.log('  console:', m.text().slice(0, 160)) })
await page.setViewport({ width: 1100, height: 760 })
const shot = async (p, name) => {
  for (const scheme of ['light', 'dark']) { await p.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }]); await p.screenshot({ path: `./.shots/${name}-${scheme}.png` }) }
  await p.emulateMediaFeatures([])
}

await page.goto(CONSOLE)
await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent.includes('Sign in with a passkey')), { timeout: 30000 })
await shot(page, 'console-signin')
const popupP = new Promise((resolve) => browser.on('targetcreated', async (t) => { if (t.type() === 'page') resolve(await t.page()) }))
await page.$$eval('button', (l) => l.find((b) => b.textContent.includes('Sign in with a passkey')).click())
const popup = await popupP
await popup.setViewport({ width: 520, height: 760 })
await popup.waitForSelector('#signin:not([hidden])', { timeout: 30000 })
check((await popup.$eval('#signin-title', (e) => e.textContent)) === 'Sign in to Console', 'the popup: sign in to Console')
await popup.click('#password-details summary')
await popup.type('#password-form input[name=name]', 'draeder'); await popup.type('#password-form input[name=password]', 'Infra-pass-2')
await popup.click('#password-button')
await popup.waitForSelector('#handoff:not([hidden])', { timeout: 90000 })
await popup.waitForFunction(() => document.querySelector('#handoff-accounts button'), { timeout: 15000 })
const asks = await popup.$eval('#handoff-text', (e) => e.textContent)
log(`popup says: ${asks}`)
check(/^Console \(127\.0\.0\.1:5174\) asks to sign in/.test(asks), 'the popup names the real origin asking')
await shot(popup, 'handoff-choose')
await popup.click('#handoff-accounts button')
const closed = await new Promise((resolve) => { popup.once('close', () => resolve(true)); setTimeout(() => resolve(false), 10000) })
check(closed, 'the popup closed itself')
await page.waitForFunction(() => document.querySelector('.nav-login')?.textContent.trim() === 'draeder', { timeout: 20000 }).catch(() => {})
check((await page.$eval('.nav-login', (e) => e.textContent.trim()).catch(() => '')) === 'draeder', 'the Console is signed in as draeder')
// Kept like a password sign-in: still signed in after a reload.
await page.reload()
await page.waitForFunction(() => document.querySelector('.nav-login')?.textContent.trim() === 'draeder', { timeout: 20000 }).catch(() => {})
check((await page.$eval('.nav-login', (e) => e.textContent.trim()).catch(() => '')) === 'draeder', 'still signed in after a reload')

await browser.close()
console.log(ok ? 'PASS' : 'FAIL')
process.exit(ok ? 0 : 1)
