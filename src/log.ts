/**
 * Audit log: one JSON line per event on stderr (collect with journald / docker logs).
 * Never log message bodies, subjects, tokens or passwords.
 */
export function audit(event: Record<string, unknown>): void {
  process.stderr.write(`${JSON.stringify({ ts: new Date().toISOString(), type: 'audit', ...event })}\n`);
}

export function info(msg: string, extra: Record<string, unknown> = {}): void {
  process.stderr.write(`${JSON.stringify({ ts: new Date().toISOString(), type: 'info', msg, ...extra })}\n`);
}
