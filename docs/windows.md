# Windows（常時起動 + Tailscale Funnel）

NUC などの Windows PC で safe-imap-mcp を常時起動し、Tailscale Funnel の HTTPS URL で claude.ai から使えるようにする手順です。Docker は使いません。

```
claude.ai ──HTTPS──▶ Tailscale Funnel (https://<PC名>.<tailnet>.ts.net) ──▶ safe-imap-mcp (127.0.0.1:8787) ──IMAPS──▶ メールサーバー
```

## 1. 必要なもの

- [Node.js](https://nodejs.org/) LTS（20 以上）、[Git for Windows](https://git-scm.com/download/win)
- Tailscale for Windows（ログイン済み）
- Tailscale の管理画面で **MagicDNS** と **HTTPS 証明書** を有効にしておく（Funnel の前提条件）

## 2. 取得とビルド

PowerShell（普通の権限）で:

```powershell
cd $env:USERPROFILE
git clone https://github.com/alphafactory-jp/safe-imap-mcp.git
cd safe-imap-mcp
npm ci
npm run build
npm test
```

## 3. 設定フォルダと秘密情報

```powershell
# 自分だけが読めるフォルダ %USERPROFILE%\.safe-imap-mcp を作る
powershell -ExecutionPolicy Bypass -File deploy\windows\protect-folder.ps1

# 設定ファイルのひな形
Copy-Item deploy\windows\env.example $env:USERPROFILE\.safe-imap-mcp\env
notepad $env:USERPROFILE\.safe-imap-mcp\env

# オーナーパスワードのハッシュ（出力された scrypt:... を env の OWNER_PASSWORD_HASH に貼る）
npm run -s hash-password

# IMAP のパスワード（画面に表示されず、履歴にも残りません）。アカウントごとに1回
powershell -ExecutionPolicy Bypass -File deploy\windows\new-secret-file.ps1 -Name imap_business_password
powershell -ExecutionPolicy Bypass -File deploy\windows\new-secret-file.ps1 -Name imap_personal_password
```

env の `C:\Users\YOU` は自分のユーザーフォルダに置き換えます。

## 4. まず手動で起動して確認

```powershell
powershell -ExecutionPolicy Bypass -File deploy\windows\run.ps1
```

別の PowerShell で `curl.exe http://127.0.0.1:8787/healthz` が `ok` を返せば起動しています。ログは `%USERPROFILE%\.safe-imap-mcp\logs` にあります。確認できたら Ctrl+C で止めます。

## 5. Tailscale Funnel で公開

```powershell
tailscale funnel --bg 8787
tailscale funnel status     # 表示された https://....ts.net を env の MCP_PUBLIC_URL に
```

`--bg` を付けると再起動後も公開が続きます。止めるときは `tailscale funnel --https=443 off`。

## 6. 起動時に自動で立ち上げる

**管理者として** PowerShell を開いて:

```powershell
cd $env:USERPROFILE\safe-imap-mcp
powershell -ExecutionPolicy Bypass -File deploy\windows\install-task.ps1
```

タスク スケジューラに `safe-imap-mcp` が登録されます。ログオンしていなくても起動し（Windows のパスワードは保存しません）、止まったら 1 分後に再起動します。削除は `Unregister-ScheduledTask -TaskName safe-imap-mcp`。

設定を変えたら、管理者の PowerShell で `powershell -ExecutionPolicy Bypass -File deploy\windows\restart.ps1` を実行します。タスクだけを止めると node.exe が残って古い設定のまま動き続けることがあるので、このスクリプトで node もまとめて止めてから起動し、応答まで確認します。

## 7. claude.ai に登録

[claude.ai のコネクタ設定](https://claude.ai/customize/connectors) → カスタムコネクタを追加 → URL に `https://<PC名>.<tailnet>.ts.net/mcp`。同意画面でオーナーパスワードを入れて許可します。

一度登録すれば、claude.ai の Web・デスクトップ・スマホと、クラウドで動く Claude Code のセッション（どのプロジェクトでも）で使えます。

PC の Claude Code からも使う場合は、env で `OAUTH_ALLOW_LOOPBACK_REDIRECTS=true` にして再起動し、その PC で:

```
claude mcp add -s user --transport http safe-imap-mail https://<PC名>.<tailnet>.ts.net/mcp
```

## 注意

- Funnel の URL はインターネットに公開されます。入口はオーナーパスワード付きの OAuth と回数制限で守っていますが、オーナーパスワードは長くしてください。
- Funnel 経由では接続元の IP がサーバーから見えないため、`ALLOWED_CLIENT_CIDRS` は使えません（全部拒否されます）。
- Funnel が転送時に Host ヘッダーを書き換える場合は `Invalid Host` で 403 になります。そのときはログに出たホスト名を `MCP_ALLOWED_HOSTS=127.0.0.1` のように env に足してください（要確認の項目です）。
- PC がスリープすると使えません。電源設定でスリープを無効にしてください。
- 接続をすべて無効にしたいときは、タスクを止めて `%USERPROFILE%\.safe-imap-mcp\state\oauth-state.json` を削除します。
