// Identidy's relying party: peer.ooo on its own domain and subdomains, the page's host elsewhere (testing).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { relyingParty, DOMAIN } from '../src/account.js'

test('the passkeys belong to peer.ooo on id.peer.ooo and every peer.ooo host', () => {
  assert.equal(relyingParty('id.peer.ooo'), DOMAIN)
  assert.equal(relyingParty('peer.ooo'), DOMAIN)
  assert.equal(relyingParty('localhost'), 'localhost')
  assert.equal(relyingParty('evilpeer.ooo'), 'evilpeer.ooo', 'only peer.ooo itself and its subdomains')
})
