// Identidy (id.peer.ooo): sign in to your peer.ooo account with a passkey (or your password), and add or
// remove passkeys. PigeonOS's Settings show this page as Accounts. Passkeys follow PigeonIdP spec chapter 10.

import '@fontsource-variable/archivo/standard.css'
import {
  connect, signInWithPasskey, signInWithPassword, listPasskeys, addAccountPasskey, removeAccountPasskey,
  DEFAULT_RELAYS, DOMAIN, NAMESPACE,
} from './account.js'
import { keepSession, keptSession, forgetSession } from './session.js'
import { aliasKey } from 'pigeonidp/records'

const $ = (id) => document.getElementById(id)
const params = new URLSearchParams(location.search)
// ?relay=ws://... for testing against a relay of your own (then no other relays are used).
const RELAYS = params.get('relay') ? params.getAll('relay') : DEFAULT_RELAYS
const AUTO_RELAYS = !params.get('relay')

let conn = null
let session = null
let connecting = null
const store = () => (connecting ??= connect({ relays: RELAYS, autoRelays: AUTO_RELAYS }).then((c) => (conn = c).store).catch((error) => { connecting = null; throw error }))

const show = (which) => { for (const id of ['signin', 'account']) $(id).hidden = id !== which }
const say = (id) => (text) => { $(id).textContent = text }
const busy = async (button, run) => {
  button.disabled = true
  try { return await run() } finally { button.disabled = false }
}
const passkeyMessage = (error) =>
  error?.name === 'NotAllowedError' ? 'No passkey was used.' : error?.message ?? String(error)

// ---- Signing in ----

async function signedIn(s) {
  session = { alias: s.alias, keys: s.keys }
  await keepSession(session).catch(() => {})
  start(session)
}

$('passkey-signin').addEventListener('click', () => busy($('passkey-signin'), async () => {
  const status = say('signin-status')
  try {
    // The prompt comes first, straight from the click: the account is looked up after (one prompt, no name).
    const s = await signInWithPasskey(store(), { onStatus: status })
    status('')
    await signedIn(s)
  } catch (error) {
    status(passkeyMessage(error))
  }
}))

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
  session = null
  await forgetSession()
  $('who').hidden = $('signout').hidden = true
  $('signin-status').textContent = ''
  show('signin')
})

// ---- The account ----

// The address is the name's lookup form (trimmed, lower-case: PigeonIdP §1.2) at the domain, as mail has it.
const address = (alias) => `${aliasKey(alias)}@${DOMAIN}`

function start(s) {
  $('address').textContent = address(s.alias)
  $('who').textContent = address(s.alias)
  $('who').hidden = $('signout').hidden = false
  show('account')
  renderPasskeys()
}

async function renderPasskeys() {
  const status = say('account-status')
  status('Loading your passkeys')
  try {
    const s = await store()
    const account = await s.find(NAMESPACE, session.alias, { waitMs: 15000 })
    const { copies } = await listPasskeys(s, account)
    const list = $('passkeys')
    list.replaceChildren(...copies.map((c) => {
      const li = document.createElement('li')
      const label = document.createElement('span')
      label.className = 'label'
      label.textContent = c.label || 'Passkey'
      const when = document.createElement('span')
      when.className = 'when'
      when.textContent = `Added ${new Date(c.created).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })}`
      const remove = document.createElement('button')
      remove.textContent = 'Remove'
      remove.addEventListener('click', () => busy(remove, async () => {
        if (!confirm(`Remove "${c.label || 'Passkey'}"? It won't sign you in any more.`)) return
        try {
          status('Removing')
          await removeAccountPasskey(s, session, c.id)
          await renderPasskeys()
        } catch (error) { status(error?.message ?? String(error)) }
      }))
      li.append(label, when, remove)
      return li
    }))
    status(copies.length ? '' : 'No passkeys yet.')
  } catch (error) {
    status(`${error?.message ?? error}. Reload to try again.`)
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
      status('Passkey added. It signs you in here and in PigeonOS.')
    } catch (error) {
      status(error?.code === 'no-prf'
        ? "This passkey can't unlock your account (its password manager doesn't support it). Try another, such as iCloud Keychain or Google Password Manager."
        : passkeyMessage(error))
    }
  })
})

// ---- Start ----

store().catch(() => {}) // connect now, so signing in doesn't wait for it

const kept = await keptSession()
if (kept) { session = kept; start(kept) } else show('signin')
