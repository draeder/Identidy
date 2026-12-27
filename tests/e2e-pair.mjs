// Pairing a PigeonStack machine from this page, end to end on this machine only: a private relay on
// 127.0.0.1:18812, a storage server, the accounts from e2e-accounts.mjs (make), and the page from
// `npx vite --port 5173 --host 127.0.0.1`. PigeonStack's pair.mjs runs as the machine, from a PigeonFS copy.
//   PIGEONSTACK=<PigeonStack folder> PIGEONFS=<PigeonFS folder> node tests/e2e-pair.mjs   (needs puppeteer-core)
import { spawn } from 'node:child_process'
import { mkdtemp, readFile } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const RELAY = 'ws://127.0.0.1:18812/ws'
const SITE = `http://127.0.0.1:5173/?relay=${RELAY}`
const t0 = Date.now(); const log = (m) => console.log(((Date.now() - t0) / 1000).toFixed(1) + 's', m)
let ok = true
const check = (cond, msg) => { console.log(`${cond ? 'ok' : 'FAIL'} - ${msg}`); if (!cond) ok = false }

// PIGEON_DIR=<a set-up PigeonStack copy>: through `./pigeon pair` itself, writing its own owner files.
const PIGEON_DIR = process.env.PIGEON_DIR
const out = PIGEON_DIR ? path.join(path.dirname(PIGEON_DIR), 'PigeonStack-data') : await mkdtemp(path.join(tmpdir(), 'pair-'))
const owners = [path.join(out, 'relay', 'owner.json'), path.join(out, 'pigeonfs', 'owner.json')]
// ANSWER=n: no --yes, the machine asks in a terminal (a pseudo-terminal from `script`) and is told no.
const ANSWER = process.env.ANSWER
const q = (a) => `'${String(a).replace(/'/g, `'\\''`)}'`
const machine = PIGEON_DIR
  ? spawn(path.join(PIGEON_DIR, 'pigeon'), ['pair', '--yes', '--no-open', '--relay', RELAY, '--site', SITE], { cwd: PIGEON_DIR, stdio: ['pipe', 'pipe', 'pipe'] })
  : ANSWER
  ? spawn('script', ['-qfc', `${q(process.execPath)} --input-type=module - test-machine ${owners.map(q).join(' ')} --no-open --relay ${q(RELAY)} --site ${q(SITE)} < ${q(path.join(process.env.PIGEONSTACK, 'pair.mjs'))}`, '/dev/null'],
    { cwd: process.env.PIGEONFS, stdio: ['pipe', 'pipe', 'pipe'] })
  : spawn(process.execPath, ['--input-type=module', '-', 'test-machine', ...owners, '--yes', '--no-open', '--relay', RELAY, '--site', SITE],
    { cwd: process.env.PIGEONFS, stdio: ['pipe', 'pipe', 'pipe'] })
if (!ANSWER && !PIGEON_DIR) createReadStream(path.join(process.env.PIGEONSTACK, 'pair.mjs')).pipe(machine.stdin)
let answered = false
machine.stdout.on('data', (b) => { if (ANSWER && !answered && /\[Y\/n\]/.test(printed + b)) { answered = true; machine.stdin.write(`${ANSWER}\n`) } })
let printed = ''
machine.stdout.on('data', (b) => { printed += b })
machine.stderr.on('data', () => {})
const exited = new Promise((r) => machine.on('exit', r))
while (!/#pair=/.test(printed) && Date.now() - t0 < 30000) await new Promise((r) => setTimeout(r, 200))
const link = printed.match(/(http\S+#pair=\S+)/)?.[1]
check(!!link, 'the machine printed a pairing link')
log(link?.replace(/pair=[0-9a-f]+/, 'pair=…'))

const { default: puppeteer } = await import('puppeteer-core')
const browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--no-proxy-server'] })
const page = await browser.newPage()
page.on('console', (m) => { if (m.type() === 'error' && !/unload/.test(m.text())) console.log('  console:', m.text().slice(0, 200)) })
await page.setViewport({ width: 900, height: 760 })
const text = (sel) => page.$eval(sel, (e) => e.textContent.trim())
const shot = async (name) => {
  for (const scheme of ['light', 'dark']) { await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }]); await page.screenshot({ path: `./.shots/${name}-${scheme}.png` }) }
  await page.emulateMediaFeatures([])
}

await page.goto(link); await page.waitForSelector('#signin:not([hidden])')
const MACHINE = PIGEON_DIR ? (await import('node:os')).hostname().split('.')[0] : 'test-machine'
check((await text('#signin-title')) === `Pair ${MACHINE}`, 'signed out: sign in to pair test-machine')
await page.click('#password-details summary')
await page.type('#password-form input[name=name]', 'draeder'); await page.type('#password-form input[name=password]', 'Infra-pass-2')
await page.click('#password-button')
await page.waitForSelector('#pair:not([hidden])', { timeout: 90000 })
check((await text('#pair-title')) === `Pair ${MACHINE}`, 'the pairing page')
await page.waitForFunction(() => /Found/.test(document.querySelector('#pair-find').textContent), { timeout: 60000 }).catch(() => {})
check((await text('#pair-find')) === `Found ${MACHINE}.`, `found the machine: ${await text('#pair-find')}`)
await shot('pair-choose')
await page.click('#pair-accounts button')
await page.waitForFunction(() => /Paired|not|No |wrong|doesn't/i.test(document.querySelector('#pair-status').textContent), { timeout: 90000 }).catch(() => {})
log(`page: ${await text('#pair-status')}`)
if (ANSWER) {
  check((await text('#pair-status')) === 'Not paired: no on test-machine.', 'told no in the terminal: the page says so')
  check(!(await readFile(owners[0], 'utf8').catch(() => null)), 'no owner written')
  await shot('pair-refused')
  await browser.close(); machine.kill()
  console.log(ok ? 'PASS' : 'FAIL'); process.exit(ok ? 0 : 1)
}
check((await text('#pair-status')).startsWith(`Paired: ${MACHINE} is draeder@peer.ooo's`), 'the page says paired')
await shot('pair-done')
const code = await Promise.race([exited, new Promise((r) => setTimeout(() => r('still running'), 15000))])
check(code === 0, `the machine finished (${code})`)
log(`machine: ${printed.split('\n').filter((l) => /Paired/.test(l)).join(' ')}`)
// The account's key, as the page has it: never printed, only compared.
const pubOnPage = await page.evaluate(async () => {
  const { keptSession } = await import('/src/session.js')
  return (await keptSession())?.keys?.pub
})
for (const f of owners) {
  const o = JSON.parse(await readFile(f, 'utf8').catch(() => '{}'))
  check(o.owner && o.owner === pubOnPage && o.alias === 'draeder', `${path.basename(path.dirname(f))}/owner.json names draeder's key`)
}
await browser.close()
machine.kill()
console.log(ok ? 'PASS' : 'FAIL')
process.exit(ok ? 0 : 1)
