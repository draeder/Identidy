// Staying signed in on this device until signing out, the way the PeerPigeon apps do it: the account's
// keys, encrypted with an AES key the browser keeps in IndexedDB and won't hand out (non-extractable).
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

export async function keepSession(session) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await deviceKey(), new TextEncoder().encode(JSON.stringify(session)))
  await kv('readwrite', (s) => s.put({ iv, data }, 'session'))
}

export async function keptSession() {
  try {
    const kept = await kv('readonly', (s) => s.get('session'))
    if (!kept) return null
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: kept.iv }, await deviceKey(), kept.data)
    const session = JSON.parse(new TextDecoder().decode(plain))
    return session?.keys?.priv ? session : null
  } catch { return null }
}

export async function forgetSession() {
  await kv('readwrite', (s) => s.delete('session')).catch(() => {})
}
