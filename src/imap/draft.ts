/**
 * Minimal RFC 5322 / MIME composer for plain-text UTF-8 drafts.
 * No SMTP code exists in this project; the result is only APPENDed to Drafts.
 */
import { randomBytes } from 'node:crypto';

export interface DraftInput {
  from: string;
  to: string[];
  cc?: string[];
  subject: string;
  body: string;
  inReplyTo?: string;
  references?: string[];
}

const ADDR_RE = /^[^\s@<>(),;:"\[\]\\]+@[^\s@<>(),;:"\[\]\\]+$/;

/** Accept "addr@example.com" or "Name <addr@example.com>". Reject anything with CR/LF. */
export function formatAddress(input: string): string {
  if (/[\r\n]/.test(input)) throw new Error('Invalid address (line break)');
  const s = input.trim();
  const m = /^(.*)<([^<>]+)>$/.exec(s);
  const name = m ? m[1].trim().replace(/^"|"$/g, '') : '';
  const address = (m ? m[2] : s).trim();
  if (!ADDR_RE.test(address)) throw new Error(`Invalid email address: ${address}`);
  if (!name) return address;
  return `${encodeWord(name)} <${address}>`;
}

/** RFC 2047 encoded-word (base64) when non-ASCII or special characters are present. */
export function encodeWord(s: string): string {
  if (/[\r\n]/.test(s)) throw new Error('Header value must not contain line breaks');
  if (/^[\x20-\x7e]*$/.test(s) && !/[=?"]/.test(s)) return s;
  // Split into chunks so each encoded-word stays under 75 chars.
  const out: string[] = [];
  let chunk = '';
  for (const ch of s) {
    if (Buffer.byteLength(chunk + ch, 'utf8') > 42) {
      out.push(chunk);
      chunk = '';
    }
    chunk += ch;
  }
  if (chunk) out.push(chunk);
  return out.map((c) => `=?UTF-8?B?${Buffer.from(c, 'utf8').toString('base64')}?=`).join('\r\n ');
}

function msgIdToken(id: string): string {
  const t = id.trim();
  if (/[\r\n\s]/.test(t) || !/^<[^<>]+>$/.test(t)) throw new Error(`Invalid Message-ID: ${id}`);
  return t;
}

export function composeDraft(d: DraftInput, now = new Date()): Buffer {
  if (d.to.length === 0) throw new Error('At least one recipient is required');
  const fromAddr = formatAddress(d.from);
  const domain = (/@([^>\s]+)>?$/.exec(fromAddr)?.[1] ?? 'localhost').replace(/[^A-Za-z0-9.-]/g, '');
  const headers: string[] = [
    `From: ${fromAddr}`,
    `To: ${d.to.map(formatAddress).join(', ')}`,
  ];
  if (d.cc?.length) headers.push(`Cc: ${d.cc.map(formatAddress).join(', ')}`);
  headers.push(
    `Subject: ${encodeWord(d.subject)}`,
    `Date: ${now.toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${randomBytes(12).toString('hex')}.draft@${domain}>`,
  );
  if (d.inReplyTo) headers.push(`In-Reply-To: ${msgIdToken(d.inReplyTo)}`);
  if (d.references?.length) headers.push(`References: ${d.references.map(msgIdToken).join(' ')}`);
  headers.push(
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    'X-Draft-Created-By: safe-imap-mcp',
  );
  const body = Buffer.from(d.body.replace(/\r?\n/g, '\r\n'), 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n');
  return Buffer.from(`${headers.join('\r\n')}\r\n\r\n${body}\r\n`, 'utf8');
}

/** "Re: " prefix unless already present (also handles Japanese "RE:" variants loosely). */
export function replySubject(subject: string | undefined): string {
  const s = (subject ?? '').trim();
  return /^re\s*:/i.test(s) ? s : `Re: ${s}`;
}

/** Quote the original body with "> " prefixes. */
export function quote(text: string, header: string): string {
  return `${header}\n${text.split(/\r?\n/).map((l) => `> ${l}`).join('\n')}`;
}
