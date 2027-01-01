// The account side of Identity (id.peer.ooo): one PeerPigeon node for the page, the PigeonIdP account store
// on it, and the three ways in: a passkey (one prompt, no name typed: PigeonIdP §10.13), a passkey for a
// named account, and the password. Same code in a browser and in Node (tests).

import { PeerPigeonNode } from 'peerpigeon'
import { openAccountRecord, validAlias } from 'pigeonidp/records'
import { createAccountStore } from 'pigeonidp/accounts'
import { getPasskeySecret, openWithPasskey, createPasskey, addPasskey, removePasskey, userHandle } from 'pigeonidp/passkeys'

/** The namespace the PeerPigeon apps' accounts are in. */
export const NAMESPACE = 'pigeon-chess'
/** The organization's domain: the passkeys' relying party, and what a name is written with (dan@peer.ooo). */
export const DOMAIN = 'peer.ooo'
// The bootstrap relays (Dan, Dec 25: "fall back to decentralize or ooo or worker.dev"). No local relay is named
// here: PeerPigeon finds them (the DNS directory, the relay lists) and asks them first (relays spec §2.4).
export const DEFAULT_RELAYS = [
  'wss://peer.ooo/ws',
  'wss://decentralize.ooo/ws',
  'wss://oooooooooooooooooooooooooooo.ooo/ws',
  'wss://freertc-decentralize-ooo-wss.draeder.workers.dev/ws',
  'wss://freertc-worker-dev.draeder.workers.dev/ws',
]
const MESH = { networkId: 'pigeonchess', sessionId: 'global' }

const coded = (message, code) => Object.assign(new Error(message), { code })

/** The relying party for this page: peer.ooo on id.peer.ooo, the page's own host elsewhere (local testing). */
export function relyingParty(hostname = globalThis.location?.hostname ?? DOMAIN) {
  return hostname === DOMAIN || hostname.endsWith(`.${DOMAIN}`) ? DOMAIN : hostname
}

/** Opens the account store on its own node; `close()` ends both. */
export async function connect({ relays = DEFAULT_RELAYS, autoRelays = true, linkMs = 30000 } = {}) {
  const node = new PeerPigeonNode({
    ...MESH,
    signalingServer: relays[0],
    signalingServers: relays.slice(1),
    automaticSignalingServer: autoRelays,
    minPeers: 0,
    maxPeers: 3,
    storage: {},
  })
  await node.start()
  const store = createAccountStore({ open: (room, options) => node.openStorage(room, options), linkMs })
  return { store, node, close: async () => { await store.close().catch(() => {}); await node.destroy?.().catch(() => {}) } }
}

async function accountOf(store, namespace, alias) {
  const account = await store.find(namespace, alias, { waitMs: 15000 })
  if (!account) throw coded(`No account called ${alias}`, 'not-found')
  return account
}

const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')

/**
 * Sign in with a passkey. With no name: one prompt, the person picks a passkey (on this device or a phone),
 * and its user handle says whose it is. If no record says so (a passkey made before its record was kept),
 * `askName()` is asked for the name; the passkey must be that name's (its handle is checked), and the
 * missing record is written so the next sign-in needs no name. Returns { alias, keys, account }. `store` may be
 * a promise of the store: with no name, the prompt is shown before it is awaited, so it follows the click.
 */
export async function signInWithPasskey(storeOrPromise, { alias = '', rp = relyingParty(), credentials, askName, lookupMs = 15000, onStatus = () => {} } = {}) {
  let got, account, passkeys, store
  if (alias) {
    store = await storeOrPromise
    if (!validAlias(alias)) throw coded("That isn't an account name", 'bad-name')
    onStatus('Looking up your account. The first time on a device this can take up to half a minute.')
    account = await accountOf(store, NAMESPACE, alias)
    passkeys = await store.findPasskeys(account)
    if (!passkeys?.copies.length) throw coded('This account has no passkey yet. Sign in with your password, then add one.', 'no-passkey')
    onStatus('Waiting for your passkey')
    got = await getPasskeySecret({ rp, copies: passkeys.copies, credentials })
  } else {
    onStatus('Waiting for your passkey')
    got = await getPasskeySecret({ rp, credentials })
    store = await storeOrPromise
    if (!got.userHandle) throw coded("That passkey didn't say whose it is", 'no-handle')
    onStatus('Looking up your account. The first time on a device this can take up to half a minute.')
    let user = await store.findPasskeyUser(got.userHandle, { waitMs: lookupMs })
    if (!user && askName) {
      const name = String((await askName()) ?? '').trim()
      if (!validAlias(name)) throw coded("That isn't an account name", 'bad-name')
      if (hex(await userHandle(NAMESPACE, name)) !== hex(got.userHandle)) throw coded(`That passkey isn't ${name}'s`, 'wrong-passkey')
      user = { namespace: NAMESPACE, alias: name, repair: true }
    }
    if (!user) throw coded("That passkey isn't one of an account's here", 'unknown-passkey')
    account = await accountOf(store, user.namespace, user.alias)
    // The missing record, with the name as the account writes it: the next sign-in needs no name.
    if (user.repair) await store.claimPasskeyUser(account.namespace, account.alias).catch(() => {})
    passkeys = await store.findPasskeys(account)
  }
  if (!passkeys) throw coded("This account's passkeys couldn't be found", 'no-passkey')
  if (!got.secret) throw coded("This passkey can't unlock accounts in this browser (no PRF). Sign in with your password.", 'no-prf')
  onStatus('Opening the account')
  const keys = await openWithPasskey(passkeys, account, got.id, got.secret).catch(() => {
    throw coded("That passkey isn't one of this account's", 'wrong-passkey')
  })
  return { alias: account.alias, keys, account }
}

/** Sign in with name and password. Returns { alias, keys, account }. */
export async function signInWithPassword(store, alias, password, { onStatus = () => {} } = {}) {
  if (!validAlias(alias)) throw coded("That isn't an account name", 'bad-name')
  onStatus('Looking up your account. The first time on a device this can take up to half a minute.')
  const account = await accountOf(store, NAMESPACE, alias)
  let keys
  try { keys = await openAccountRecord(account, password) } catch { throw coded('Wrong password', 'wrong-password') }
  // An account with passkeys gets its passkeys' sign-in record if it lacks one (PigeonIdP §10.8), so its
  // passkeys sign in without a name. In the background: the sign-in doesn't wait for it.
  store.findPasskeys(account).then((p) => p?.copies?.length && store.claimPasskeyUser(account.namespace, account.alias)).catch(() => {})
  return { alias: account.alias, keys, account }
}

/**
 * Puts what the storage servers hold of the account in the list its post-quantum key signs (PigeonIdP spec §11.4).
 * After signing in and when the page opens signed in; it never throws, and what fails is done the next time.
 */
export async function coverAccount(store, session) {
  try {
    const account = await store.find(NAMESPACE, session.alias, { waitMs: 15000 })
    return account?.pub === session.keys.pub ? await store.cover(account, session.keys) : null
  } catch { return null }
}

/** The account's passkeys: its current record's copies, newest first. */
export async function listPasskeys(store, account) {
  const record = await store.findPasskeys(account)
  return { record, copies: [...(record?.copies ?? [])].sort((a, b) => b.created - a.created) }
}

/** Make a passkey (this device, or a phone by QR code: the browser offers both) and keep it. */
export async function addAccountPasskey(store, session, { label = '', rp = relyingParty(), credentials, onStatus = () => {} } = {}) {
  // The prompt first, straight from the click (Safari refuses one that comes later); then the account's
  // current record, which the new copy is sealed and signed against.
  onStatus('Waiting for your passkey')
  const made = await createPasskey({ rp, rpName: DOMAIN, namespace: NAMESPACE, alias: session.alias, credentials })
  onStatus('Saving')
  const account = await accountOf(store, NAMESPACE, session.alias)
  const { record } = await listPasskeys(store, account)
  const next = await addPasskey(record, { account, keys: session.keys, rp, ...made, label })
  const result = await store.publishPasskeys(next, account, session.keys)
  if (result !== 'ok') throw coded('Another change came first. Try again.', 'stale')
  return next
}

/** Take a passkey out of the account. */
export async function removeAccountPasskey(store, session, id) {
  const account = await accountOf(store, NAMESPACE, session.alias)
  const { record } = await listPasskeys(store, account)
  if (!record) return null
  const next = await removePasskey(record, { account, keys: session.keys, id })
  const result = await store.publishPasskeys(next, account, session.keys)
  if (result !== 'ok') throw coded('Another change came first. Try again.', 'stale')
  return next
}
