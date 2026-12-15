# Security

Please report vulnerabilities privately via GitHub Security Advisories on this repository.

Scope notes:
- This server is designed for a single owner. Anyone who knows the owner password can authorize a client.
- Keep `STATE_DIR` private (mode 0700); it holds registered clients and hashed tokens.
- Prefer an IMAP account or ACL that the mail server itself limits to read + APPEND to Drafts.
