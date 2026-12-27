// Signing in to another app through this page (the Console first: Dan, Dec 26, "I can't sign in with a
// passkey"). The app opens id.peer.ooo/#signin-for=<its name> in a popup and keeps the popup's window. This
// page says it is ready; the app answers with a one-time public key (ECDH P-256); the person picks an account
// (or signs in to one, with a passkey or a phone); this page encrypts { alias, keys } to that one-time key
// and posts it back to the app, which alone can open it. The app's real origin (the browser's, not anything
// the app says) is shown before anything is sent.

const HELLO = 'id.peer.ooo/handoff'

/** The app asking, from this page's address fragment, or null. */
export function handoffFromHash(hash = globalThis.location?.hash ?? '') {
  const p = new URLSearchParams(hash.replace(/^#/, ''))
  if (!p.has('signin-for')) return null
  const app = (p.get('signin-for') || 'An app').trim().slice(0, 40)
  return { app }
}

/** Waits for the app's one-time key: { origin, key } (origin is "null" for an app in a sandboxed frame, as in Loft). */
export function waitForRequest(opener = globalThis.opener) {
  return new Promise((resolve, reject) => {
    if (!opener) return reject(new Error('No app opened this page: open it from the app that asks.'))
    const onMessage = (e) => {
      if (e.source !== opener || e.data?.t !== 'request' || e.data?.hello !== HELLO || !e.data.key) return
      removeEventListener('message', onMessage)
      clearInterval(ready)
      resolve({ origin: e.origin, key: e.data.key })
    }
    addEventListener('message', onMessage)
    // Until the app answers (it may still be setting up its listener).
    const say = () => { try { opener.postMessage({ hello: HELLO, t: 'ready' }, '*') } catch { /* closed */ } }
    say()
    const ready = setInterval(say, 500)
  })
}

const b64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)))

/** Encrypts the session to the app's key and posts it to the app (only to the origin that asked). */
export async function sendSession({ origin, key }, session, opener = globalThis.opener) {
  const theirs = await crypto.subtle.importKey('jwk', key, { name: 'ECDH', namedCurve: 'P-256' }, false, [])
  const mine = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey'])
  const aes = await crypto.subtle.deriveKey({ name: 'ECDH', public: theirs }, mine.privateKey, { name: 'AES-GCM', length: 256 }, false, ['encrypt'])
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aes, new TextEncoder().encode(JSON.stringify({ alias: session.alias, keys: session.keys })))
  const epk = await crypto.subtle.exportKey('jwk', mine.publicKey)
  // A sandboxed frame's origin is "null" and can only be reached with '*': what is sent is sealed to its key.
  opener.postMessage({ hello: HELLO, t: 'session', epk, iv: b64(iv), data: b64(data) }, origin === 'null' ? '*' : origin)
}

/** In words, for the page: who is asking. */
export function requesterText(app, origin) {
  if (origin === 'null') return `${app}, an app running in Loft`
  try { return `${app} (${new URL(origin).host})` } catch { return app }
}
