// Copies the chat encryption module built by `pnpm --filter @chronos/chat-crypto build:wasm` into
// public/chat-crypto, where the app loads it from (src/lib/chat/wasm-crypto.ts).
import { cpSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const web = path.dirname(path.dirname(new URL(import.meta.url).pathname));
const from = path.join(web, '../../packages/chat-crypto/pkg');
const to = path.join(web, 'public/chat-crypto');
if (!existsSync(path.join(from, 'chronos_chat_crypto.js'))) {
  process.stderr.write('Build it first: pnpm --filter @chronos/chat-crypto build:wasm\n');
  process.exit(1);
}
mkdirSync(to, { recursive: true });
for (const file of ['chronos_chat_crypto.js', 'chronos_chat_crypto_bg.wasm'])
  cpSync(path.join(from, file), path.join(to, file));
process.stdout.write('chat crypto installed in public/chat-crypto\n');
