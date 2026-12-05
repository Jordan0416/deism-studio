// Generates a new access key, adds ONLY its SHA-256 hash to keys/access-keys.json
// and prints the key once. Keep the printed key; it cannot be recovered.
//   npm run keygen -- "Label for this key"
// New keys take effect in the next build/release. Remove an entry to revoke it.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const file = join(root, 'keys', 'access-keys.json');
const label = (process.argv.slice(2).join(' ') || 'Key').slice(0, 60);

// 20 symbols x 5 bits = 100 bits from the OS CSPRNG (rejection-free: 32 symbols).
const bytes = randomBytes(20);
const symbols = [...bytes].map((b) => ALPHABET[b & 31]).join('');
const key = `DS-${symbols.slice(0, 5)}-${symbols.slice(5, 10)}-${symbols.slice(10, 15)}-${symbols.slice(15, 20)}`;
const sha256 = createHash('sha256').update(`deism-studio-access-v1:${key}`).digest('hex');

mkdirSync(dirname(file), { recursive: true });
const list = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
list.push({ id: randomUUID(), label, sha256, created: new Date().toISOString().slice(0, 10) });
writeFileSync(file, JSON.stringify(list, null, 2) + '\n');
console.log(`\nNew access key (${label}):\n\n    ${key}\n\nOnly its hash was saved to keys/access-keys.json. Store the key somewhere safe.\n`);
