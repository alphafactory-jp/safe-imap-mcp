/**
 * A deliberately narrow wrapper around ImapFlow.
 *
 * The ImapFlow instance is private. Only these operations are exposed:
 *   - LIST                      (listMailboxes)
 *   - EXAMINE + UID SEARCH      (search)
 *   - EXAMINE + UID FETCH       (fetchSummaries / fetchSource) using BODY.PEEK
 *   - APPEND to the Drafts box  (appendDraft) — only when drafts are enabled
 *
 * There is intentionally no code path for STORE (flags / \Seen), EXPUNGE,
 * MOVE, COPY, DELETE, RENAME, CREATE or SMTP. Mailboxes are always opened
 * with EXAMINE (readOnly: true), so the server itself refuses writes and
 * does not set \Seen.
 */
import { ImapFlow, type FetchMessageObject, type SearchObject } from 'imapflow';
import type { AccountConfig } from '../config.js';

export interface MailboxInfo {
  path: string;
  name: string;
  specialUse?: string;
  delimiter?: string;
}

export interface MessageSummary {
  uid: number;
  date?: string;
  from?: string;
  to?: string;
  subject?: string;
  messageId?: string;
  inReplyTo?: string;
  seen: boolean;
  size?: number;
}

const CONNECT_TIMEOUT_MS = 15_000;

function fmtAddr(list?: { name?: string; address?: string }[]): string | undefined {
  if (!list || list.length === 0) return undefined;
  return list.map((a) => (a.name ? `${a.name} <${a.address ?? ''}>` : a.address ?? '')).join(', ');
}

function toSummary(m: FetchMessageObject): MessageSummary {
  const e = m.envelope;
  return {
    uid: m.uid,
    date: (e?.date ?? m.internalDate)?.toString() ? new Date((e?.date ?? m.internalDate) as Date).toISOString() : undefined,
    from: fmtAddr(e?.from),
    to: fmtAddr(e?.to),
    subject: e?.subject,
    messageId: e?.messageId,
    inReplyTo: e?.inReplyTo,
    seen: m.flags ? m.flags.has('\\Seen') : false,
    size: m.size,
  };
}

export class ReadOnlyMailbox {
  readonly #account: AccountConfig;

  constructor(account: AccountConfig) {
    this.#account = account;
  }

  get id(): string {
    return this.#account.id;
  }

  get draftsEnabled(): boolean {
    return this.#account.draftsEnabled;
  }

  get fromAddress(): string {
    return this.#account.fromAddress;
  }

  /** Open a short-lived connection, run fn, and always log out. */
  async #withClient<T>(fn: (c: ImapFlow) => Promise<T>): Promise<T> {
    const a = this.#account;
    const client = new ImapFlow({
      host: a.host,
      port: a.port,
      secure: true, // implicit TLS (IMAPS). Plain-text IMAP is not supported.
      auth: { user: a.user, pass: a.password },
      tls: {
        rejectUnauthorized: a.rejectUnauthorized,
        ca: a.ca,
        servername: a.servername,
        minVersion: 'TLSv1.2',
      },
      logger: false,
      connectionTimeout: CONNECT_TIMEOUT_MS,
      greetingTimeout: CONNECT_TIMEOUT_MS,
      disableAutoIdle: true,
    });
    // Avoid an unhandled 'error' event crashing the process.
    client.on('error', () => {});
    await client.connect();
    try {
      return await fn(client);
    } finally {
      await client.logout().catch(() => client.close());
    }
  }

  #assertAllowed(path: string): void {
    const allow = this.#account.allowedMailboxes;
    if (allow && !allow.includes(path)) {
      throw new Error(`Mailbox "${path}" is not in the allowed list for account "${this.id}"`);
    }
  }

  /** Run fn with the mailbox opened via EXAMINE (read-only). */
  async #examine<T>(path: string, fn: (c: ImapFlow) => Promise<T>): Promise<T> {
    this.#assertAllowed(path);
    return this.#withClient(async (c) => {
      const lock = await c.getMailboxLock(path, { readOnly: true });
      try {
        if (!c.mailbox || c.mailbox.readOnly !== true) {
          throw new Error('Refusing to continue: mailbox was not opened read-only');
        }
        return await fn(c);
      } finally {
        lock.release();
      }
    });
  }

  async listMailboxes(): Promise<MailboxInfo[]> {
    const boxes = await this.#withClient((c) => c.list());
    const allow = this.#account.allowedMailboxes;
    return boxes
      .filter((b) => !allow || allow.includes(b.path))
      .map((b) => ({ path: b.path, name: b.name, specialUse: b.specialUse, delimiter: b.delimiter }));
  }

  /** Search and return the newest `limit` matches (by UID, descending). */
  async search(path: string, query: SearchObject, limit: number): Promise<{ total: number; messages: MessageSummary[] }> {
    return this.#examine(path, async (c) => {
      const uids = (await c.search(query, { uid: true })) || [];
      const picked = [...uids].sort((x, y) => y - x).slice(0, limit);
      const messages: MessageSummary[] = [];
      if (picked.length > 0) {
        for await (const m of c.fetch(picked, { uid: true, envelope: true, flags: true, size: true, internalDate: true }, { uid: true })) {
          messages.push(toSummary(m));
        }
      }
      messages.sort((x, y) => y.uid - x.uid);
      return { total: uids.length, messages };
    });
  }

  /** Fetch the raw RFC822 source (BODY.PEEK[]), capped at maxBytes. */
  async fetchSource(path: string, uid: number, maxBytes: number): Promise<{ summary: MessageSummary; source: Buffer; truncated: boolean } | null> {
    return this.#examine(path, async (c) => {
      const m = await c.fetchOne(
        String(uid),
        { uid: true, envelope: true, flags: true, size: true, internalDate: true, source: { start: 0, maxLength: maxBytes } },
        { uid: true },
      );
      if (!m || !m.source) return null;
      return { summary: toSummary(m), source: m.source, truncated: (m.size ?? 0) > m.source.length };
    });
  }

  /** Find messages in `path` related to the given Message-IDs (via Message-ID / References / In-Reply-To headers). */
  async findByMessageIds(path: string, ids: string[], limit: number): Promise<MessageSummary[]> {
    return this.#examine(path, async (c) => {
      const found = new Set<number>();
      for (const id of ids.slice(0, 50)) {
        for (const header of ['message-id', 'references', 'in-reply-to']) {
          const r = (await c.search({ header: { [header]: id } }, { uid: true })) || [];
          r.forEach((u) => found.add(u));
        }
        if (found.size >= limit) break;
      }
      const uids = [...found].sort((a, b) => a - b).slice(-limit);
      const out: MessageSummary[] = [];
      if (uids.length) {
        for await (const m of c.fetch(uids, { uid: true, envelope: true, flags: true, size: true, internalDate: true }, { uid: true })) {
          out.push(toSummary(m));
        }
      }
      return out;
    });
  }

  /** Resolve the Drafts mailbox: explicit config, else the \Drafts special-use mailbox. */
  async resolveDraftsMailbox(): Promise<string> {
    if (this.#account.draftsMailbox) return this.#account.draftsMailbox;
    const boxes = await this.#withClient((c) => c.list());
    const d = boxes.find((b) => b.specialUse === '\\Drafts');
    if (!d) throw new Error(`No \\Drafts mailbox found for "${this.id}". Set IMAP_${this.id.toUpperCase()}_DRAFTS_MAILBOX.`);
    return d.path;
  }

  /**
   * APPEND a new message to the Drafts mailbox. This is the only write
   * operation in the codebase and it can only target the Drafts mailbox.
   */
  async appendDraft(raw: Buffer): Promise<{ mailbox: string; uid?: number }> {
    if (!this.#account.draftsEnabled) throw new Error(`Drafts are disabled for account "${this.id}"`);
    const mailbox = await this.resolveDraftsMailbox();
    const res = await this.#withClient((c) => c.append(mailbox, raw, ['\\Draft', '\\Seen']));
    return { mailbox, uid: res ? res.uid : undefined };
  }
}
