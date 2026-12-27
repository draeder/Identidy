// Two accounts signed in at once on id.peer.ooo (Dan, Dec 26: "dan" day to day and "draeder" for
// infrastructure). On this machine only: a private relay on 127.0.0.1:18812, a storage server, two accounts
// made here, and the page from `npx vite --port 5173 --host 127.0.0.1`. Never public relays or servers.
//   node tests/e2e-accounts.mjs make   (once: creates the two accounts)
//   node tests/e2e-accounts.mjs        (needs puppeteer-core)
import { connect } from '../src/account.js'

const RELAY = 'ws://127.0.0.1:18812/ws'
const URL = `http://127.0.0.1:5173/?relay=${RELAY}`
const ACCOUNTS = [['dan', 'Day-to-day-pass-1'], ['draeder', 'Infra-pass-2']]
const t0 = Date.now(); const log = (m) => console.log(((Date.now() - t0) / 1000).toFixed(1) + 's', m)
let ok = true
const check = (cond, msg) => { console.log(`${cond ? 'ok' : 'FAIL'} - ${msg}`); if (!cond) ok = false }

if (process.argv[2] === 'make') {
  const { generateRandomPair } = await import('unsea')
  const { createAccountRecord } = await import('pigeonidp/records')
  const conn = await connect({ relays: [RELAY], autoRelays: false })
  for (const [alias, password] of ACCOUNTS) {
    const keys = await generateRandomPair()
    const record = await createAccountRecord({ alias, namespace: 'pigeon-chess', keys, password })
    log(`made ${alias}: ${await conn.store.publish(record)}`)
  }
  await conn.close?.()
  process.exit(0)
}

const { default: puppeteer } = await import('puppeteer-core') // needs puppeteer-core
const browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--no-proxy-server'] })
const page = await browser.newPage()
page.on('console', (m) => { if (m.type() === 'error') console.log('  console:', m.text().slice(0, 200)) })
page.on('dialog', (d) => d.accept())
await page.setViewport({ width: 900, height: 760 })
const text = (sel) => page.$eval(sel, (e) => e.textContent.trim())
const visible = (sel) => page.$eval(sel, (e) => !e.closest('[hidden]')).catch(() => false)
const menuItems = () => page.$$eval('#account-list .item', (l) => l.map((e) => (e.classList.contains('current') ? '* ' : '') + e.textContent))
const signInWithPassword = async (name, password) => {
  if (!(await page.$eval('#password-details', (d) => d.open))) await page.click('#password-details summary')
  await page.$eval('#password-form input[name=name]', (e) => { e.value = '' }); await page.$eval('#password-form input[name=password]', (e) => { e.value = '' })
  await page.type('#password-form input[name=name]', name); await page.type('#password-form input[name=password]', password)
  await page.click('#password-button')
  await page.waitForFunction((n) => document.querySelector('#address')?.textContent === `${n}@peer.ooo` && !document.querySelector('#account').hidden, { timeout: 90000 }, name)
}
const addressIs = (n) => page.waitForFunction((a) => document.querySelector('#address')?.textContent === a && !document.querySelector('#account').hidden, { timeout: 15000 }, `${n}@peer.ooo`).then(() => true, () => false)
const shot = async (name) => {
  for (const scheme of ['light', 'dark']) {
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }])
    await page.screenshot({ path: `./.shots/${name}-${scheme}.png` })
  }
  await page.emulateMediaFeatures([])
}

await page.goto(URL); await page.waitForSelector('#signin:not([hidden])')
check(!(await visible('#accounts')), 'signed out: no account menu')
await signInWithPassword('dan', ACCOUNTS[0][1]); log('signed in as dan')
await page.click('#who')
check(JSON.stringify(await menuItems()) === JSON.stringify(['* dan@peer.ooo']), `menu: ${await menuItems()}`)
check((await text('#signout')) === 'Sign out of dan@peer.ooo', 'sign out names the account')
check(!(await visible('#signout-all')), 'one account: no "sign out of all"')
await shot('menu-one')

// Add a second account.
await page.click('#add-account')
await page.waitForSelector('#signin:not([hidden])')
check((await text('#signin-title')) === 'Add another account', 'add another account page')
check((await text('#add-cancel')) === 'Back to dan@peer.ooo', 'a way back to dan')
await shot('add-account')
await page.click('#add-cancel')
check(await addressIs('dan'), 'back to dan without adding')
await page.click('#who'); await page.click('#add-account')
await signInWithPassword('draeder', ACCOUNTS[1][1]); log('signed in as draeder too')
await page.click('#who')
check(JSON.stringify(await menuItems()) === JSON.stringify(['dan@peer.ooo', '* draeder@peer.ooo']), `menu: ${await menuItems()}`)
check(await visible('#signout-all'), 'two accounts: "sign out of all" shown')
await shot('menu-two')

// Switch.
await page.$$eval('#account-list .item', (l) => l.find((e) => e.textContent === 'dan@peer.ooo').click())
check((await addressIs('dan')) && (await text('#who')) === 'dan@peer.ooo', 'switched to dan')
await page.waitForFunction(() => !/Loading/.test(document.querySelector('#account-status').textContent), { timeout: 60000 })
log(`dan's devices: ${await text('#account-status') || 'listed'}`)

// Both still signed in after a reload, dan in use.
await page.reload(); await page.waitForSelector('#account:not([hidden])')
await page.click('#who')
check(JSON.stringify(await menuItems()) === JSON.stringify(['* dan@peer.ooo', 'draeder@peer.ooo']), `after reload: ${await menuItems()}`)

// Sign dan out: draeder is used.
await page.click('#signout')
check(await addressIs('draeder'), 'signed dan out: draeder in use')
await page.click('#who')
check(JSON.stringify(await menuItems()) === JSON.stringify(['* draeder@peer.ooo']), `menu: ${await menuItems()}`)
await page.keyboard.press('Escape')

// Sign out of all.
await page.click('#who'); await page.click('#add-account'); await signInWithPassword('dan', ACCOUNTS[0][1])
await page.click('#who'); await page.click('#signout-all')
await page.waitForSelector('#signin:not([hidden])')
check((await text('#signin-title')) === 'Sign in to your account' && !(await visible('#add-cancel')), 'signed out of all: the plain sign-in page')
await page.reload(); await page.waitForSelector('#signin:not([hidden])')
check(true, 'still signed out after a reload')

// A device signed in before this change (one session under 'session'): still signed in, as the one account.
const keys = await (async () => {
  const { openAccountRecord } = await import('pigeonidp/records')
  const conn = await connect({ relays: [RELAY], autoRelays: false })
  const rec = await conn.store.find('pigeon-chess', 'dan', { waitMs: 15000 })
  const k = await openAccountRecord(rec, ACCOUNTS[0][1])
  await conn.close?.()
  return k
})()
await page.evaluate(async (session) => {
  const db = await new Promise((res, rej) => { const r = indexedDB.open('identidy-session', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error) })
  const tx = (mode, run) => new Promise((res, rej) => { const t = db.transaction('kv', mode); const q = run(t.objectStore('kv')); t.oncomplete = () => res(q.result); t.onerror = () => rej(t.error) })
  let key = await tx('readonly', (s) => s.get('device-key'))
  if (!key) { key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']); await tx('readwrite', (s) => s.put(key, 'device-key')) }
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(session)))
  await tx('readwrite', (s) => s.put({ iv, data }, 'session'))
  db.close()
}, { alias: 'dan', keys })
await page.reload()
check(await addressIs('dan'), 'signed in before multi-account: still signed in')
await page.click('#who')
check(JSON.stringify(await menuItems()) === JSON.stringify(['* dan@peer.ooo']), `old session in the menu: ${await menuItems()}`)

await browser.close()
console.log(ok ? 'PASS' : 'FAIL')
process.exit(ok ? 0 : 1)
