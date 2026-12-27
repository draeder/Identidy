// Pairing a PigeonStack machine with an account (./pigeon pair opens id.peer.ooo/#pair=<room>&name=<machine>).
// The machine waits in a one-time room on the mesh; this page joins it, and once an account is picked, signs
// "pair <room> <machine> as <account>" with that account's keys and sends it there. Only the signature and the
// account's public key leave the page. The machine checks the signature against the account's record on the
// storage servers, asks in its terminal, and writes the account as its owner (PigeonStack's pair.mjs).

import { PeerPigeonNode } from 'peerpigeon'
import { signMessage } from 'unsea'

const APP = 'pigeonstack-pair'

/** What is signed: the same text, field for field, as PigeonStack's pair.mjs checks. */
export const pairText = ({ room, machine, alias, pub, at }) => [APP, 1, room, machine, alias, pub, at].join('|')

/** The pairing this page was opened for, from its address's fragment (never sent to a server), or null. */
export function pairingFromHash(hash = globalThis.location?.hash ?? '') {
  const p = new URLSearchParams(hash.replace(/^#/, ''))
  const room = p.get('pair') ?? ''
  const machine = (p.get('name') ?? '').trim().slice(0, 64)
  // The relay the machine is on (PigeonStack's pair.mjs names it), met there first: wss only.
  const relay = /^wss:\/\/[^\s"'<>]+$/.test(p.get('relay') ?? '') ? p.get('relay') : null
  return /^[0-9a-f]{32}$/.test(room) && machine ? { room, machine, relay } : null
}

/**
 * Join the machine's pairing room. `onState` gets: 'looking' | 'found' | 'checking' | 'confirm' |
 * { paired: alias } | { refused: why }. `pair(session)` signs and sends until the machine answers.
 */
export async function joinPairing({ room, machine, relay = null, relays, onState = () => {} }) {
  relays = relay ? [relay, ...relays.filter((r) => r !== relay)] : relays
  const node = new PeerPigeonNode({
    networkId: APP, sessionId: room,
    // The bootstrap relays only, as the machine (PigeonStack's pair.mjs): a local relay found by itself may be
    // one the machine isn't on.
    signalingServer: relays[0], signalingServers: relays.slice(1), automaticSignalingServer: false,
    minPeers: 0, maxPeers: 3, storage: {},
  })
  let found = false, sending = null, done = false
  onState('looking')
  node.on('message', (m) => {
    const d = m?.data
    if (m?.local || done || !d || d.app !== APP || d.room !== room) return
    if (d.t === 'here' && !found) { found = true; onState('found') }
    else if (d.t === 'checking' || d.t === 'confirm') { stop(); onState(d.t) } // it has the pairing: no more sends
    else if (d.t === 'paired') { done = true; stop(); onState({ paired: String(d.alias ?? '') }) }
    else if (d.t === 'refused') { stop(); onState({ refused: String(d.why ?? 'Not paired.') }) }
  })
  await node.start()
  const stop = () => { if (sending) { clearInterval(sending); sending = null } }
  return {
    async pair(session) {
      stop()
      const at = Date.now()
      const pub = session.keys.pub
      const sig = await signMessage(pairText({ room, machine, alias: session.alias, pub, at }), session.keys)
      const send = () => node.broadcast({ app: APP, room, t: 'pair', alias: session.alias, pub, at, sig })
      send()
      // Until the machine answers (a message sent before the link is up is lost).
      sending = setInterval(send, 2000)
    },
    close: async () => { stop(); await node.destroy?.().catch?.(() => {}) },
  }
}
