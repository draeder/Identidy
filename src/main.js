// Identity (id.peer.ooo): sign in to your peer.ooo account with a passkey (or your password), and add or
// remove passkeys. PigeonOS's Settings show this page as Accounts. Passkeys follow PigeonIdP spec chapter 10.

import '@fontsource-variable/archivo/standard.css'
import {
  connect, signInWithPasskey, signInWithPassword, listPasskeys, addAccountPasskey, removeAccountPasskey, coverAccount,
  DEFAULT_RELAYS, DOMAIN, NAMESPACE,
} from './account.js'
import { keepSession, keptSession, keptSessions, useSession, forgetSession } from './session.js'
import { aliasKey } from 'pigeonidp/records'
import { pairingFromHash, joinPairing } from './pair.js'
import { handoffFromHash, waitForRequest, sendSession, requesterText } from './handoff.js'

const $ = (id) => document.getElementById(id)
const params = new URLSearchParams(location.search)
// ?relay=ws://... for testing against a relay of your own (then no other relays are used).
const RELAYS = params.get('relay') ? params.getAll('relay') : DEFAULT_RELAYS
const AUTO_RELAYS = !params.get('relay')

let conn = null
let session = null
let connecting = null
const store = () => (connecting ??= connect({ relays: RELAYS, autoRelays: AUTO_RELAYS }).then((c) => (conn = c).store).catch((error) => { connecting = null; throw error }))

const show = (which) => { for (const id of ['signin', 'account', 'pair', 'handoff']) $(id).hidden = id !== which }
const say = (id) => (text) => { $(id).textContent = text }
const busy = async (button, run) => {
  button.disabled = true
  try { return await run() } finally { button.disabled = false }
}
const passkeyMessage = (error) =>
  error?.name === 'NotAllowedError' ? 'No passkey was used.' : error?.message ?? String(error)

// ---- PigeonOS's login screen: "Sign in with phone" ----
// PigeonOS opens this page over its login screen as ?os-login=<name> (the account picked there), in a
// Chromium of its own. The passkey comes from the phone: Chromium shows its QR code and the phone confirms
// over Bluetooth. The account, once open, is left in window.__pigeonosLogin for PigeonOS's login helper,
// which reads it through Chromium's own debugging pipe (nothing leaves this computer), checks it and lets
// the login through. Nothing is kept here: the Chromium and its folder are gone after.
const OS_LOGIN = params.has('os-login') ? aliasKey(params.get('os-login') || '') : null
if (OS_LOGIN != null) {
  document.body.classList.add('os-login')
  $('os-brand').hidden = false
  $('signin-title').textContent = 'Sign in with your phone'
  $('signin-text').textContent = OS_LOGIN
    ? `As ${OS_LOGIN}@${DOMAIN}. Your phone shows a code to scan after you press the button, or asks for its passkey if it is near.`
    : 'Your phone shows a code to scan after you press the button.'
  $('passkey-signin').textContent = 'Sign in with your phone'
  $('password-details').hidden = true
  $('os-cancel').hidden = false
  $('os-cancel').addEventListener('click', () => { window.__pigeonosLogin = { cancel: true } })
}
// The passkey from a phone: Chromium goes straight to its QR code ("hybrid", WebAuthn's hints).
const phoneCredentials = globalThis.navigator?.credentials
  ? { get: (o) => navigator.credentials.get({ ...o, publicKey: { ...o.publicKey, hints: ['hybrid'] } }) }
  : undefined
const fromPhone = OS_LOGIN != null ? phoneCredentials : undefined

// ---- Signing in ----

// The password form is emptied once used, so the next account added doesn't start with this one's name.
const clearPasswordForm = () => { $('password-form').reset(); $('password-details').open = false }

async function signedIn(s) {
  clearPasswordForm()
  session = { alias: s.alias, keys: s.keys }
  await keepSession(session).catch(() => {})
  if (PAIR && !pairDone) return showPair()
  if (HANDOFF && !handoffDone) return showHandoff()
  start(session)
}

// ---- Signing in to another app (the Console) through this page: #signin-for=<app> in a popup it opened ----

const HANDOFF = OS_LOGIN == null ? handoffFromHash() : null
let request = null, handoffDone = false
const handoffStatus = say('handoff-status')

async function showHandoff() {
  $('accounts').hidden = true
  show('handoff')
  $('handoff-title').textContent = `Sign in to ${HANDOFF.app}`
  request ??= waitForRequest().catch((error) => { handoffStatus(error?.message ?? String(error)); return null })
  const req = await request
  if (!req) return
  $('handoff-text').textContent = `${requesterText(HANDOFF.app, req.origin)} asks to sign in as one of your accounts. It gets that account's keys, as when you sign in there with a password.`
  const { sessions, active } = await keptSessions()
  const ordered = [...sessions].sort((a, b) => (aliasKey(b.alias) === active) - (aliasKey(a.alias) === active))
  $('handoff-accounts').replaceChildren(...ordered.map((s, i) => {
    const li = document.createElement('li')
    const b = document.createElement('button')
    b.className = i === 0 ? 'primary' : ''
    b.textContent = `Continue as ${address(s.alias)}`
    b.addEventListener('click', async () => {
      for (const x of $('handoff-accounts').querySelectorAll('button')) x.disabled = true
      try {
        await sendSession(req, s)
        handoffDone = true
        handoffStatus(`Signed in to ${HANDOFF.app} as ${address(s.alias)}. This window closes now.`)
        history.replaceState(null, '', location.pathname + location.search)
        setTimeout(() => window.close(), 800)
      } catch (error) {
        for (const x of $('handoff-accounts').querySelectorAll('button')) x.disabled = false
        handoffStatus(`${HANDOFF.app} couldn't be reached: ${error?.message ?? error}. Try again from ${HANDOFF.app}.`)
      }
    })
    li.append(b)
    return li
  }))
}
$('handoff-add').addEventListener('click', () => {
  $('signin-title').textContent = `Sign in to ${HANDOFF.app}`
  $('signin-text').textContent = 'With a passkey on this device, or your phone. The accounts already signed in here stay signed in.'
  $('signin-status').textContent = ''
  $('add-cancel').textContent = 'Back'
  $('add-cancel').hidden = !session
  show('signin')
})
$('handoff-cancel').addEventListener('click', () => window.close())

// ---- Pairing a PigeonStack machine (./pigeon pair opens #pair=<room>&name=<machine>) ----
// Pick one of the accounts signed in here (or sign in to another); the machine then asks in its terminal.

const PAIR = OS_LOGIN == null ? pairingFromHash() : null
let pairing = null, pairDone = false, pairBusy = false
const pairFind = say('pair-find'), pairStatus = say('pair-status')

async function showPair() {
  $('pair-title').textContent = `Pair ${PAIR.machine}`
  $('accounts').hidden = true
  show('pair')
  const { sessions, active } = await keptSessions()
  // The one in use first.
  const ordered = [...sessions].sort((a, b) => (aliasKey(b.alias) === active) - (aliasKey(a.alias) === active))
  $('pair-accounts').replaceChildren(...ordered.map((s, i) => {
    const li = document.createElement('li')
    const b = document.createElement('button')
    b.className = i === 0 ? 'primary' : ''
    b.textContent = `Pair with ${address(s.alias)}`
    b.addEventListener('click', () => pairAs(s))
    li.append(b)
    return li
  }))
  pairing ??= joinPairing({ ...PAIR, relays: RELAYS, autoRelays: AUTO_RELAYS, onState: pairState }).catch((error) => { pairing = null; pairFind(`Couldn't reach the mesh: ${error?.message ?? error}`); return null })
}

function pairState(state) {
  if (state === 'looking') pairFind(`Looking for ${PAIR.machine}…`)
  else if (state === 'found') pairFind(`Found ${PAIR.machine}.`)
  else if (state === 'checking') pairStatus(`${PAIR.machine} is checking the account…`)
  else if (state === 'confirm') pairStatus(`Confirm on ${PAIR.machine}: its terminal asks you now.`)
  else if (state?.paired != null) {
    pairDone = true; pairBusy = false
    for (const b of $('pair-accounts').querySelectorAll('button')) b.disabled = true
    $('pair-add').hidden = true
    pairStatus(`Paired: ${PAIR.machine} is ${address(state.paired)}'s. It shows in console.peerpigeon.io under Relays.`)
    history.replaceState(null, '', location.pathname + location.search) // the one-time room is used up
  } else if (state?.refused != null) {
    pairBusy = false
    for (const b of $('pair-accounts').querySelectorAll('button')) b.disabled = false
    pairStatus(state.refused)
  }
}

async function pairAs(s) {
  if (pairBusy || pairDone) return
  const p = await pairing
  if (!p) return
  pairBusy = true
  for (const b of $('pair-accounts').querySelectorAll('button')) b.disabled = true
  pairStatus(`Sending to ${PAIR.machine} as ${address(s.alias)}…`)
  await p.pair(s)
}

$('pair-add').addEventListener('click', () => {
  $('signin-title').textContent = `Pair ${PAIR.machine}`
  $('signin-text').textContent = 'Sign in to the account it should be paired with. The ones already signed in here stay signed in.'
  $('signin-status').textContent = ''
  $('add-cancel').textContent = 'Back'
  $('add-cancel').hidden = !session
  show('signin')
})

// ---- More than one account (Dan, Dec 26: "dan" day to day, "draeder" for infrastructure) ----
// The menu under the address in the bar: every account signed in here (pick one to use it), add another,
// sign this one out, or all of them.

const menu = $('account-menu')
const openMenu = (open) => { menu.hidden = !open; $('who').setAttribute('aria-expanded', String(open)) }
$('who').addEventListener('click', (e) => { e.stopPropagation(); openMenu(menu.hidden) })
document.addEventListener('click', (e) => { if (!menu.hidden && !menu.contains(e.target)) openMenu(false) })
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') openMenu(false) })

async function renderAccounts() {
  const { sessions, active } = await keptSessions()
  $('account-list').replaceChildren(...sessions.map((s) => {
    const li = document.createElement('li')
    const b = document.createElement('button')
    b.className = `item${aliasKey(s.alias) === active ? ' current' : ''}`
    b.setAttribute('role', 'menuitem')
    b.textContent = address(s.alias)
    b.addEventListener('click', async () => {
      openMenu(false)
      if (aliasKey(s.alias) === active) return
      const now = await useSession(s.alias)
      if (now) { session = now; start(now) }
    })
    li.append(b)
    return li
  }))
  $('signout').textContent = session ? `Sign out of ${address(session.alias)}` : 'Sign out'
  $('signout-all').hidden = sessions.length < 2
}

function addAccount() {
  openMenu(false)
  $('signin-title').textContent = 'Add another account'
  $('signin-text').textContent = 'Sign in to another account. The ones already signed in here stay signed in.'
  $('signin-status').textContent = ''
  $('add-cancel').textContent = `Back to ${address(session.alias)}`
  $('add-cancel').hidden = false
  $('accounts').hidden = true
  show('signin')
}
$('add-account').addEventListener('click', addAccount)
$('add-cancel').addEventListener('click', () => { if (PAIR && !pairDone) showPair(); else if (HANDOFF && !handoffDone) showHandoff(); else if (session) start(session) })

function signInPage() {
  if (OS_LOGIN == null) {
    $('signin-title').textContent = 'Sign in to your account'
    $('signin-text').textContent = 'The account you use for PigeonOS, PigeonChess, Jot and the other PeerPigeon apps.'
  }
  $('add-cancel').hidden = true
  $('accounts').hidden = true
  show('signin')
}

// A passkey whose sign-in record is missing (made before it was kept): the name is asked for once, checked
// against the passkey, and the record written. PigeonOS's login screen already has the name.
function askName() {
  if (OS_LOGIN) return OS_LOGIN
  say('signin-status')('Almost there: type your account name to finish signing in.')
  const form = $('name-form')
  form.hidden = false
  $('name-input').focus()
  return new Promise((resolve) => {
    form.addEventListener('submit', (e) => {
      e.preventDefault()
      form.hidden = true
      resolve(String(new FormData(form).get('name') ?? ''))
    }, { once: true })
  })
}

// "Sign in with your phone" here too (Dan, Dec 25: on his Mac the button only ever used the Mac's own
// passkey): the browser goes straight to its QR code for a phone (hints, Safari 18.4+, Chrome 129+).
$('passkey-phone').hidden = OS_LOGIN != null || !phoneCredentials
$('passkey-phone').addEventListener('click', () => passkeySignIn($('passkey-phone'), phoneCredentials))
$('passkey-signin').addEventListener('click', () => passkeySignIn($('passkey-signin'), fromPhone))

function passkeySignIn(button, credentials) { return busy(button, async () => {
  const status = say('signin-status')
  try {
    // The prompt comes first, straight from the click: the account is looked up after (one prompt, no name).
    const s = await signInWithPasskey(store(), { onStatus: status, askName, ...(credentials ? { credentials } : {}) })
    if (OS_LOGIN != null) {
      if (OS_LOGIN && aliasKey(s.alias) !== OS_LOGIN) { status(`That passkey is ${aliasKey(s.alias)}'s, not ${OS_LOGIN}'s. Try again with ${OS_LOGIN}'s.`); return }
      status('Signed in. Back to PigeonOS.')
      window.__pigeonosLogin = { alias: s.alias, keys: s.keys }
      return
    }
    status('')
    await signedIn(s)
  } catch (error) {
    status(passkeyMessage(error))
  }
}) }

$('password-form').addEventListener('submit', (e) => {
  e.preventDefault()
  const form = new FormData(e.target)
  return busy($('password-button'), async () => {
    const status = say('signin-status')
    try {
      const s = await signInWithPassword(await store(), String(form.get('name')).trim(), String(form.get('password')), { onStatus: status })
      status('')
      await signedIn(s)
    } catch (error) {
      status(error?.message ?? String(error))
    }
  })
})

$('signout').addEventListener('click', async () => {
  openMenu(false)
  const next = session ? await forgetSession(session.alias) : null
  $('signin-status').textContent = ''
  if (next) { session = next; start(next) } else { session = null; signInPage() }
})
$('signout-all').addEventListener('click', async () => {
  openMenu(false)
  await forgetSession()
  session = null
  $('signin-status').textContent = ''
  signInPage()
})

// ---- The account ----

// The address is the name's lookup form (trimmed, lower-case: PigeonIdP §1.2) at the domain, as mail has it.
const address = (alias) => `${aliasKey(alias)}@${DOMAIN}`

function start(s) {
  $('address').textContent = address(s.alias)
  $('who').textContent = address(s.alias)
  $('accounts').hidden = false
  $('add-cancel').hidden = true
  $('account-status').textContent = ''
  $('passkeys').replaceChildren()
  $('add-label').value = ''
  show('account')
  renderAccounts()
  renderPasskeys()
  // Later than the page's own reads, and never in their way.
  setTimeout(() => { if (session === s) store().then((st) => coverAccount(st, s)).catch(() => {}) }, 8000)
}

// The device's kind, to start its name with (Dan, Dec 25: name devices: Dan's MacBook Pro, iPhone, iPad).
// iPadOS says it is a Mac; a Mac has no touch screen.
function deviceGuess() {
  const ua = navigator.userAgent || ''
  if (/iPhone/.test(ua)) return 'iPhone'
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'iPad'
  if (/Macintosh/.test(ua)) return 'Mac'
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'Android phone' : 'Android tablet'
  if (/Windows/.test(ua)) return 'Windows PC'
  if (/CrOS/.test(ua)) return 'Chromebook'
  if (/Linux/.test(ua)) return 'Linux computer'
  return 'This device'
}

let rendering = 0
async function renderPasskeys() {
  // Switched to another account meanwhile: this account's list is not shown.
  const me = session, mine = ++rendering
  const still = () => mine === rendering && session === me
  if (!$('add-label').value) $('add-label').value = session?.alias ? `${session.alias}'s ${deviceGuess()}` : deviceGuess()
  const status = say('account-status')
  status('Loading your passkeys')
  try {
    const s = await store()
    const account = await s.find(NAMESPACE, me.alias, { waitMs: 15000 })
    const { copies } = await listPasskeys(s, account)
    if (!still()) return
    const list = $('passkeys')
    list.replaceChildren(...copies.map((c) => {
      const li = document.createElement('li')
      const label = document.createElement('span')
      label.className = 'label'
      label.textContent = c.label || 'A device'
      const when = document.createElement('span')
      when.className = 'when'
      when.textContent = `Added ${new Date(c.created).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })}`
      const remove = document.createElement('button')
      remove.textContent = 'Remove'
      remove.addEventListener('click', () => busy(remove, async () => {
        if (!confirm(`Remove "${c.label || 'this device'}"? Its passkey won't sign you in any more.`)) return
        try {
          status('Removing')
          await removeAccountPasskey(s, me, c.id)
          await renderPasskeys()
        } catch (error) { status(error?.message ?? String(error)) }
      }))
      li.append(label, when, remove)
      return li
    }))
    status(copies.length ? '' : 'No devices yet: add this one.')
    $('add-button').disabled = false
  } catch (error) {
    if (!still()) return
    // Not reached is not "no devices": adding one now could write over the list (PigeonIdP §10.12).
    $('add-button').disabled = true
    status(error?.code === 'no-servers'
      ? "Your devices couldn't be loaded: no storage server answered. Reload in a moment to try again."
      : `${error?.message ?? error}. Reload to try again.`)
  }
}

$('add-form').addEventListener('submit', (e) => {
  e.preventDefault()
  return busy($('add-button'), async () => {
    const status = say('account-status')
    try {
      await addAccountPasskey(await store(), session, { label: $('add-label').value.trim(), onStatus: status })
      $('add-label').value = ''
      await renderPasskeys()
      status('Device added. Its passkey signs you in here and in PigeonOS, beside your other devices.')
    } catch (error) {
      status(error?.code === 'no-prf'
        ? "This passkey can't unlock your account (its password manager doesn't support it). Try another, such as iCloud Keychain or Google Password Manager."
        : passkeyMessage(error))
    }
  })
})

// ---- Start ----

store().catch(() => {}) // connect now, so signing in doesn't wait for it

const kept = OS_LOGIN != null ? null : await keptSession() // the login screen's page keeps nothing
if (HANDOFF) {
  if (kept) { session = kept; showHandoff() } else {
    signInPage()
    $('signin-title').textContent = `Sign in to ${HANDOFF.app}`
    $('signin-text').textContent = 'With a passkey on this device, or your phone. Then pick the account.'
    request = waitForRequest().catch(() => null) // answer the app at once, so it knows this window is up
  }
} else if (PAIR) {
  // Sign in first if no account is signed in here.
  if (kept) { session = kept; showPair() } else {
    signInPage()
    $('signin-title').textContent = `Pair ${PAIR.machine}`
    $('signin-text').textContent = 'Sign in to the account it should be paired with: a passkey on this device, or your phone.'
  }
} else if (kept) { session = kept; start(kept) } else signInPage()
