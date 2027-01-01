import puppeteer from 'puppeteer-core'
// Run: a relay (127.0.0.1:18812, private), a storage server, the account dan / Day-to-day-pass-1 and npm run dev
// on localhost:5173 first (see README). Never public relays or storage servers.
const URL = 'http://localhost:5173/?relay=ws://127.0.0.1:18812/ws'
const t0 = Date.now(); const log = (m) => console.log(((Date.now() - t0) / 1000).toFixed(1) + 's', m)
const browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--no-proxy-server', '--host-resolver-rules=MAP localhost 127.0.0.1'] })
const page = await browser.newPage()
page.on('console', (m) => { if (m.type() === 'error') console.log('  console:', m.text().slice(0, 200)) })
await page.setViewport({ width: 900, height: 760 })
const cdp = await page.createCDPSession()
await cdp.send('WebAuthn.enable')
const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: {
  protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal', hasResidentKey: true, hasUserVerification: true,
  isUserVerified: true, automaticPresenceSimulation: true, hasPrf: true } })
const text = (sel) => page.$eval(sel, (e) => e.textContent.trim())
const waitText = async (sel, re, ms = 60000) => { await page.waitForFunction((s, r) => new RegExp(r).test(document.querySelector(s)?.textContent ?? ''), { timeout: ms }, sel, re.source) }

await page.goto(URL); await page.waitForSelector('#signin:not([hidden])')
await page.screenshot({ path: './.shots/1-signin.png' }); log('sign-in page')
// 1. Password
await page.click('#password-details summary')
await page.type('#password-form input[name=name]', 'dan'); await page.type('#password-form input[name=password]', 'Day-to-day-pass-1')
await page.click('#password-button')
await page.waitForSelector('#account:not([hidden])', { timeout: 90000 }); log('signed in with password: ' + await text('#address'))
await waitText('#account-status', /No devices yet|^$/)
// 2. Add a passkey
await page.type('#add-label', 'Test laptop'); await page.click('#add-button')
await waitText('#account-status', /Device added|[Ee]rror|can't|couldn't/, 90000); log('add: ' + await text('#account-status'))
log('listed: ' + await page.$$eval('#passkeys li .label', (l) => l.map((e) => e.textContent).join(', ')))
await page.screenshot({ path: './.shots/2-account.png' })
const creds = (await cdp.send('WebAuthn.getCredentials', { authenticatorId })).credentials
log(`authenticator holds ${creds.length} passkey(s), rp ${creds[0]?.rpId}, user handle ${creds[0]?.userHandle?.length} b64 chars`)
// 3. Sign out, passkey only
await page.click('#who'); await page.click('#signout'); await page.waitForSelector('#signin:not([hidden])')
await page.click('#passkey-signin')
await page.waitForSelector('#account:not([hidden])', { timeout: 90000 }).catch(async () => log('passkey sign-in failed: ' + await text('#signin-status')))
log('signed in with passkey: ' + await text('#address').catch(() => '-'))
// 4. Remove
page.on('dialog', (d) => d.accept())
await waitText('#passkeys', /Test laptop/)
await page.click('#passkeys li button')
await waitText('#account-status', /No devices yet/, 90000); log('removed: ' + await text('#account-status'))
// 5. A removed passkey no longer signs in
await page.click('#who'); await page.click('#signout'); await page.waitForSelector('#signin:not([hidden])')
await page.click('#passkey-signin')
await waitText('#signin-status', /isn't|couldn't|No passkey|didn't/, 90000).catch(() => {})
log('after removal, passkey sign-in says: ' + await text('#signin-status'))
await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]); await page.screenshot({ path: './.shots/3-signin-dark.png' })
await browser.close(); process.exit(0)
