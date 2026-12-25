// A passkey whose sign-in record (PigeonIdP §10.8) is missing: the name is asked for, checked against the
// passkey, and the record written so the next sign-in needs no name.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateRandomPair } from 'unsea'
import { createAccountRecord } from 'pigeonidp/records'
import { createAccountStore } from 'pigeonidp/accounts'
import { addPasskey, rpSalt, userHandle, b64url, unb64url, PASSKEY_USERS_ROOM } from 'pigeonidp/passkeys'
import { signInWithPasskey, NAMESPACE } from '../src/account.js'

const RP = 'peer.ooo'

function memoryRooms() {
  const rooms = new Map()
  const open = async (name, { owner } = {}) => {
    const id = owner ? `${owner}:${name}` : name
    if (!rooms.has(id)) rooms.set(id, new Map())
    const data = rooms.get(id)
    return {
      async retrieve(space, key) { const v = data.get(`${space}:${key}`); return v === undefined ? null : { value: structuredClone(v) } },
      async put(space, key, value) {
        if (space === 'frozen' && data.has(`${space}:${key}`)) throw new Error('frozen')
        data.set(`${space}:${key}`, structuredClone(value))
      },
      async close() {},
    }
  }
  return { open, rooms }
}

async function setUp() {
  const mem = memoryRooms()
  const store = createAccountStore({ open: mem.open })
  const keys = await generateRandomPair()
  const account = await createAccountRecord({ alias: 'dan', namespace: NAMESPACE, keys, password: 'Correct-Horse-9' })
  assert.equal(await store.publish(account, keys), 'ok')
  const id = b64url(crypto.getRandomValues(new Uint8Array(16)))
  const secret = crypto.getRandomValues(new Uint8Array(32))
  const passkeys = await addPasskey(null, { account, keys, rp: RP, id, salt: await rpSalt(RP), secret, label: 'Phone', now: 1 })
  assert.equal(await store.publishPasskeys(passkeys, account, keys), 'ok')
  mem.rooms.get(PASSKEY_USERS_ROOM).clear() // the record as it is for Dan: missing
  const handle = await userHandle(NAMESPACE, 'dan')
  // The phone's passkey, as WebAuthn returns it.
  const credentials = { get: async () => ({
    rawId: unb64url(id).buffer,
    response: { userHandle: handle.buffer },
    getClientExtensionResults: () => ({ prf: { results: { first: secret.buffer } } }),
  }) }
  return { mem, store, keys, credentials, handle }
}

test('a passkey with no sign-in record: the name is asked, checked, the account opens and the record is written', async () => {
  const t = await setUp()
  let asked = 0
  const s = await signInWithPasskey(t.store, { rp: RP, credentials: t.credentials, lookupMs: 0, askName: () => { asked++; return 'Dan' } })
  assert.equal(asked, 1)
  assert.equal(s.keys.pub, t.keys.pub)
  assert.deepEqual(await createAccountStore({ open: t.mem.open }).findPasskeyUser(t.handle), { namespace: NAMESPACE, alias: 'dan' })
  // Next time no name is asked.
  const again = await signInWithPasskey(t.store, { rp: RP, credentials: t.credentials, lookupMs: 0, askName: () => { throw new Error('asked again') } })
  assert.equal(again.keys.pub, t.keys.pub)
})

test("a name the passkey isn't for is refused, and nothing is written", async () => {
  const t = await setUp()
  await assert.rejects(signInWithPasskey(t.store, { rp: RP, credentials: t.credentials, lookupMs: 0, askName: () => 'eve' }), (e) => e.code === 'wrong-passkey')
  assert.equal(t.mem.rooms.get(PASSKEY_USERS_ROOM).size, 0)
})

test('with no way to ask, the passkey is still called unknown', async () => {
  const t = await setUp()
  await assert.rejects(signInWithPasskey(t.store, { rp: RP, credentials: t.credentials, lookupMs: 0 }), (e) => e.code === 'unknown-passkey')
})
