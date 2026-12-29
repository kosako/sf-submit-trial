# 会員向けセミナー申込フォーム

会員がログインして、セミナーに申し込む小さな Web アプリです。Node.js の標準機能だけで動きます。

- `app/server.mjs`: 製品の本体
- `acceptance/`: 受入確認 (製品を外から動かして確かめる)
- `product.json`: 起動の方法、共通基準、検証環境で使えない接続先
- `docs/`: 受入確認を書く人と、実装する人への手引き
- `changes/<変更要求>/`: 変更ごとの合意資料と説明

## 動かし方

```sh
PORT=3000 node app/server.mjs
```

検証用の利用者は `alice` / `alice-pass` と `bob` / `bob-pass` です。

## 画面の約束

- `POST /login` (`login`, `password`): 成功すると 303 で `/apply` へ。
- `GET /apply`: 申込フォーム。
- `POST /applications` (`seminar`, `name`, `email`, `phone`, `note`): 受け付けると 303 で `/applications/<受付番号>` へ。
- `GET /applications`: 自分の申込の一覧。各申込は `data-application-id="<受付番号>"` を持つ要素で表す。
- `GET /applications/<受付番号>`: 自分の申込の内容。
- 環境変数 `CRM_WEBHOOK_URL` があると、申込を受け付けるたびに、その URL へ JSON を POST する。
