# 通しテスト（GreenMail）

本物のメールサーバーに触らずに、テスト用 IMAP サーバー [GreenMail](https://greenmail-mail-test.github.io/greenmail/) で全体を確かめる手順です。ここに出てくるパスワードはすべてテスト用の値です。

```bash
# 1. テスト用 IMAP/SMTP サーバー
docker run -d --name gm -p 3025:3025 -p 3993:3993 \
  -e GREENMAIL_OPTS='-Dgreenmail.setup.test.smtp -Dgreenmail.setup.test.imaps -Dgreenmail.hostname=0.0.0.0 -Dgreenmail.users=biz:testpass123@example.test,me:testpass456@example.test -Dgreenmail.users.login=email' \
  greenmail/standalone:2.1.2

# 2. テストメールを入れる（見積もりのスレッド 2 通、なりすまし 1 通、個人宛 1 通、Drafts フォルダ作成）
python3 test/seed.py

# 3. サーバー起動（GreenMail は自己署名証明書なので、テストに限り検証を切ります）
export MCP_PUBLIC_URL=http://localhost:8787 ALLOW_INSECURE_HTTP=1
export OWNER_PASSWORD_HASH="$(printf '%s' 'owner-test-password' | node dist/scripts/hash-password.js)"
export OAUTH_ALLOWED_REDIRECT_URIS=http://localhost:9999/callback STATE_DIR=/tmp/smcp-state
export IMAP_ACCOUNTS=business,personal
export IMAP_BUSINESS_HOST=127.0.0.1 IMAP_BUSINESS_PORT=3993 IMAP_BUSINESS_USER=biz@example.test IMAP_BUSINESS_PASSWORD=testpass123
export IMAP_BUSINESS_TLS_REJECT_UNAUTHORIZED=false IMAP_BUSINESS_ENABLE_DRAFTS=true IMAP_BUSINESS_DRAFTS_MAILBOX=Drafts
export IMAP_PERSONAL_HOST=127.0.0.1 IMAP_PERSONAL_PORT=3993 IMAP_PERSONAL_USER=me@example.test IMAP_PERSONAL_PASSWORD=testpass456
export IMAP_PERSONAL_TLS_REJECT_UNAUTHORIZED=false
npm start &

# 4. 通しテスト
OWNER_PASSWORD=owner-test-password npm run test:e2e
```

確認している項目:

- 許可していない戻り先 URL でのクライアント登録を拒否
- 同意画面、間違ったパスワードの拒否、認可コードの使い回し拒否
- 送信・削除・移動・フラグ系のツールが存在しないこと
- 日本語件名・差出人・日付での検索
- 本文を読んでも未読のまま（EXAMINE + BODY.PEEK）
- スレッドの組み立て
- 本文に偽の「囲み終わり」を書いても無害化されること
- 返信下書き（宛先・件名・In-Reply-To・References の補完）と、下書き無効アカウントでの拒否
- 不正なトークンの拒否、リフレッシュトークンの交換と古いトークンの無効化

メモ: GreenMail の FROM 検索は部分一致になりません（Dovecot などは RFC どおり部分一致）。テストではアドレス全体で検索しています。
