import { defineConfig } from 'vite'

// id.peer.ooo: index.html and src/. `npm run dev` serves it on http://localhost:5173 (a secure page to
// the browser, as localhost is: PeerPigeon, UnSea and PigeonIdP need WebCrypto, which only secure pages get).
export default defineConfig({
  build: { target: 'es2022', chunkSizeWarningLimit: 2000 },
})
