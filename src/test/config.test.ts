import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../config.js';

function withEnv(vars: Record<string, string>, fn: () => void): void {
  const saved = { ...process.env };
  for (const k of Object.keys(process.env)) if (k.startsWith('IMAP_') || k.startsWith('MCP_')) delete process.env[k];
  Object.assign(process.env, vars);
  try {
    fn();
  } finally {
    process.env = saved;
  }
}

const base = { MCP_PUBLIC_URL: 'https://mail.example.test', OWNER_PASSWORD_HASH: 'scrypt:1:1:1:a:b' };

test('IMAP_DEFAULT_* and IMAP_PASSWORD_DIR are shared across accounts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'smcp-'));
  writeFileSync(join(dir, 'imap_sales_password'), 'pw-sales\n');
  withEnv(
    {
      ...base,
      IMAP_ACCOUNTS: 'sales,support',
      IMAP_DEFAULT_HOST: 'imap.example.test',
      IMAP_DEFAULT_PORT: '10993',
      IMAP_PASSWORD_DIR: dir,
      IMAP_SALES_USER: 'sales@example.test',
      IMAP_SUPPORT_USER: 'support@example.test',
      IMAP_SUPPORT_HOST: 'other.example.test',
      IMAP_SUPPORT_PASSWORD: 'pw-support',
    },
    () => {
      const [sales, support] = loadConfig().accounts;
      assert.equal(sales.host, 'imap.example.test');
      assert.equal(sales.port, 10993);
      assert.equal(sales.password, 'pw-sales');
      assert.equal(support.host, 'other.example.test');
      assert.equal(support.port, 10993);
      assert.equal(support.password, 'pw-support');
      assert.equal(sales.rejectUnauthorized, true);
    },
  );
});

test('USER never falls back and "default" is reserved', () => {
  withEnv({ ...base, IMAP_ACCOUNTS: 'a', IMAP_DEFAULT_HOST: 'h', IMAP_DEFAULT_USER: 'x', IMAP_A_PASSWORD: 'p' }, () => {
    assert.throws(() => loadConfig(), /IMAP_A_USER/);
  });
  withEnv({ ...base, IMAP_ACCOUNTS: 'default' }, () => {
    assert.throws(() => loadConfig(), /reserved/);
  });
});
