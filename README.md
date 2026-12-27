# Identidy

id.peer.ooo: your peer.ooo account. Sign in with a passkey (on this device, or by scanning a QR code with
your phone) or your password, and add or remove passkeys. PigeonOS shows this page in Settings as
**Accounts**. Passkeys follow PigeonIdP's spec, chapter 10: each one seals the account's keys with its own
secret (WebAuthn PRF), kept on PeerPigeon's storage servers. There is no server of its own.

```
npm install
npm run dev        # http://localhost:5173  (?relay=ws://127.0.0.1:18812/ws for a local relay)
npm test
npm run deploy     # Cloudflare, id.peer.ooo
```

## Testing end to end, on this machine only

A private relay, a storage server and an account, then Chrome with a virtual passkey authenticator:

```
FREERTC_PUBLIC=false HOST=127.0.0.1 PORT=18812 FREERTC_TUNNEL=off FREERTC_DIRECT=off FREERTC_PUNCH=off \
  FREERTC_LINKS=off FREERTC_LAN=off KADEMLIA_BOOTSTRAP_URLS= npx freertc dev
node -e "import('peerpigeon').then(({PeerPigeonNode})=>PeerPigeonNode.storageServer({signalingServer:'ws://127.0.0.1:18812/ws',automaticSignalingServer:false}).start())"
# make the account Dan / Correct-Horse-9 against that relay, then:
npx vite --port 5173 --host 127.0.0.1
node tests/e2e-local.mjs   # needs puppeteer-core
node tests/e2e-accounts.mjs make && node tests/e2e-accounts.mjs   # two accounts signed in at once
node tests/e2e-pair.mjs      # a PigeonStack machine paired (PIGEONSTACK=, PIGEONFS= folders)
node tests/e2e-handoff.mjs   # the Console signed in through this page (the Console on 127.0.0.1:5174)
```

It signs in with the password, adds a passkey, signs in with the passkey alone, removes it, and checks the
removed passkey no longer signs in.
