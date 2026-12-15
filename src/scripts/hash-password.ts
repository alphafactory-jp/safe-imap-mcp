/**
 * Create OWNER_PASSWORD_HASH. Reads the password from stdin (not argv) so it
 * never lands in shell history or the process list.
 *
 *   npm run hash-password            (prompts, input hidden)
 *   printf '%s' "$PW" | npm run -s hash-password
 */
import { stdin, stdout } from 'node:process';
import { hashPassword } from '../auth/password.js';

async function readHidden(prompt: string): Promise<string> {
  if (!stdin.isTTY) {
    const chunks: Buffer[] = [];
    for await (const c of stdin) chunks.push(c as Buffer);
    return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
  }
  stdout.write(prompt);
  stdin.setRawMode(true);
  stdin.resume();
  let s = '';
  return new Promise((resolve) => {
    stdin.on('data', (buf: Buffer) => {
      for (const ch of buf.toString('utf8')) {
        if (ch === '\r' || ch === '\n') {
          stdin.setRawMode(false);
          stdin.pause();
          stdout.write('\n');
          resolve(s);
          return;
        }
        if (ch === '\u0003') process.exit(130);
        if (ch === '\u007f') s = s.slice(0, -1);
        else s += ch;
      }
    });
  });
}

const pw = await readHidden('Owner password (12+ chars): ');
console.log(await hashPassword(pw));
