// Staying signed in on this device until signing out, the way the PeerPigeon apps do it: the account's
// keys, encrypted with an AES key the browser keeps in IndexedDB and won't hand out (non-extractable).
// More than one account can be signed in at once (Dan, Dec 26: "dan" day to day and "draeder" for
// infrastructure): each is kept under its name's lookup form, with the one in use marked.
import { aliasKey } from 'pigeonidp/records'

// The name from before the page was called Identity: browsers hold sessions under it, and PigeonOS hands its
// sign-in over there, so changing it would sign everyone out.
const DB = 'identidy-session'

const open = () => new Promise((resolve, reject) => {
  const req = indexedDB.open(DB, 1)
  req.onupgradeneeded = () => req.result.createObjectStore('kv')
  req.onsuccess = () => resolve(req.result)
  req.onerror = () => reject(req.error)
})
const kv = async (mode, run) => {
  const db = await open()
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('kv', mode)
      const req = run(tx.objectStore('kv'))
      tx.oncomplete = () => resolve(req.result)
      tx.onerror = tx.onabort = () => reject(tx.error || req.error)
    })
  } finally { db.close() }
}
const deviceKey = async () => {
  const kept = await kv('readonly', (s) => s.get('device-key'))
  if (kept) return kept
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
  await kv('readwrite', (s) => s.put(key, 'device-key'))
  return key
}
const seal = async (value) => {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await deviceKey(), new TextEncoder().encode(JSON.stringify(value)))
  return { iv, data }
}
const unseal = async (kept) => {
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: kept.iv }, await deviceKey(), kept.data)
  return JSON.parse(new TextDecoder().decode(plain))
}

// { active: <name's lookup form> | null, sessions: [{ alias, keys }] }, in the order they were signed in.
async function readAll() {
  try {
    const kept = await kv('readonly', (s) => s.get('sessions'))
    if (kept) {
      const all = await unseal(kept)
      const sessions = (Array.isArray(all?.sessions) ? all.sessions : []).filter((s) => s?.alias && s?.keys?.priv)
      const active = sessions.some((s) => aliasKey(s.alias) === all.active) ? all.active : (sessions[0] ? aliasKey(sessions[0].alias) : null)
      return { active, sessions }
    }
    // Kept before more than one account could be: the one session becomes the list.
    const old = await kv('readonly', (s) => s.get('session'))
    if (old) {
      const s = await unseal(old)
      if (s?.alias && s?.keys?.priv) return { active: aliasKey(s.alias), sessions: [{ alias: s.alias, keys: s.keys }] }
    }
  } catch { /* unreadable: none kept */ }
  return { active: null, sessions: [] }
}
async function writeAll(all) {
  const sealed = await seal(all)
  await kv('readwrite', (s) => { s.delete('session'); return s.put(sealed, 'sessions') })
}

/** Keep a signed-in account (replacing its earlier session) and make it the one in use. */
export async function keepSession(session) {
  const all = await readAll()
  const key = aliasKey(session.alias)
  const kept = { alias: session.alias, keys: session.keys }
  const at = all.sessions.findIndex((s) => aliasKey(s.alias) === key)
  if (at >= 0) all.sessions[at] = kept; else all.sessions.push(kept)
  all.active = key
  await writeAll(all)
}

/** Every account signed in on this device, and which is in use. */
export async function keptSessions() { return readAll() }

/** The account in use, or null. */
export async function keptSession() {
  const all = await readAll()
  return all.sessions.find((s) => aliasKey(s.alias) === all.active) ?? null
}

/** Use another account that is signed in here. */
export async function useSession(alias) {
  const all = await readAll()
  const key = aliasKey(alias)
  if (!all.sessions.some((s) => aliasKey(s.alias) === key)) return null
  all.active = key
  await writeAll(all)
  return all.sessions.find((s) => aliasKey(s.alias) === key)
}

/** Sign one account out (the next one left, if any, is used), or every account with no name. */
export async function forgetSession(alias) {
  if (alias == null) { await kv('readwrite', (s) => { s.delete('session'); return s.delete('sessions') }).catch(() => {}); return null }
  const all = await readAll()
  const key = aliasKey(alias)
  all.sessions = all.sessions.filter((s) => aliasKey(s.alias) !== key)
  if (all.active === key) all.active = all.sessions[0] ? aliasKey(all.sessions[0].alias) : null
  await writeAll(all).catch(() => {})
  return all.sessions.find((s) => aliasKey(s.alias) === all.active) ?? null
}
