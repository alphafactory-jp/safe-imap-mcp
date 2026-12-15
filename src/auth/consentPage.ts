function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export function consentPage(o: { requestId: string; clientName?: string; redirectUri: string; error?: string }): string {
  const host = (() => {
    try {
      return new URL(o.redirectUri).host;
    } catch {
      return o.redirectUri;
    }
  })();
  return `<!DOCTYPE html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>safe-imap-mcp: 接続の許可</title>
<style>body{font-family:system-ui,sans-serif;max-width:28rem;margin:3rem auto;padding:0 1rem;line-height:1.6}
input,button{font-size:1rem;padding:.5rem;width:100%;box-sizing:border-box;margin:.25rem 0}
.err{color:#b00020}.muted{color:#555;font-size:.9rem}</style></head>
<body>
<h1>メールへの接続を許可しますか？</h1>
<p><strong>${esc(o.clientName ?? 'Unknown client')}</strong>（戻り先: ${esc(host)}）が、メールの<strong>読み取り</strong>を求めています。</p>
<p class="muted">送信・削除・移動・既読化はできません。下書きの作成は、サーバー側で有効にしている場合だけ可能です。</p>
${/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(o.redirectUri) ? '<p class="err">注意: 戻り先がこのコンピューター上のプログラム（localhost）です。自分で今 Claude Code などから接続を始めた場合だけ許可してください。</p>' : ''}
${o.error ? `<p class="err">${esc(o.error)}</p>` : ''}
<form method="post" action="/consent">
<input type="hidden" name="request_id" value="${esc(o.requestId)}">
<label>オーナーパスワード<input type="password" name="password" autocomplete="current-password" autofocus></label>
<button type="submit" name="action" value="approve">許可する</button>
<button type="submit" name="action" value="deny" formnovalidate>拒否する</button>
</form>
</body></html>`;
}
