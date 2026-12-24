// The account side of Identidy (id.peer.ooo): one PeerPigeon node for the page, the PigeonIdP account store
// on it, and the three ways in: a passkey (one prompt, no name typed: PigeonIdP §10.13), a passkey for a
// named account, and the password. Same code in a browser and in Node (tests).

import { PeerPigeonNode } from 'peerpigeon'
import { openAccountRecord, validAlias } from 'pigeonidp/records'
import { createAccountStore } from 'pigeonidp/accounts'
import { getPasskeySecret, openWithPasskey, createPasskey, addPasskey, removePasskey } from 'pigeonidp/passkeys'

/** The namespace the PeerPigeon apps' accounts are in. */
export const NAMESPACE = 'pigeon-chess'
/** The organization's domain: the passkeys' relying party, and what a name is written with (dan@peer.ooo). */
export const DOMAIN = 'peer.ooo'
export const DEFAULT_RELAYS = ['wss://peer.ooo/ws', 'wss://ef0d4c0a988ec0d2.decentralize.ooo:8443/ws']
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

/**
 * Sign in with a passkey. With no name: one prompt, the person picks a passkey (on this device or a phone),
 * and its user handle says whose it is. Returns { alias, keys, account }. `store` may be a promise of the store:
 * with no name, the prompt is shown before it is awaited, so it follows the click at once.
 */
export async function signInWithPasskey(storeOrPromise, { alias = '', rp = relyingParty(), credentials, onStatus = () => {} } = {}) {
  let got, account, passkeys, store
  if (alias) {
    store = await storeOrPromise
    if (!validAlias(alias)) throw coded("That isn't an account name", 'bad-name')
    onStatus('Looking up the account')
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
    onStatus('Looking up the account')
    const user = await store.findPasskeyUser(got.userHandle)
    if (!user) throw coded("That passkey isn't one of an account's here", 'unknown-passkey')
    account = await accountOf(store, user.namespace, user.alias)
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
  onStatus('Looking up the account')
  const account = await accountOf(store, NAMESPACE, alias)
  let keys
  try { keys = await openAccountRecord(account, password) } catch { throw coded('Wrong password', 'wrong-password') }
  return { alias: account.alias, keys, account }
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
