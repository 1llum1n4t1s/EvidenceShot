# 採用済み設計判断

[DESIGN.md](../../DESIGN.md) から分離した、採用済みの設計判断とそのトレードオフです。

## 最小権限と都度注入

常時 `<all_urls>` を要求せず、`activeTab` と `scripting` で利用者が開始したタブへ capture controller を都度注入します。閲覧権限を狭くできる一方、ブラウザ内部ページや Chrome Web Store などスクリプト注入禁止ページは撮影できず、background で利用者向けエラーへ正規化します。

## ブラウザ共通 Composer

Canvas 合成と PNG メタデータ処理を `src/shared/composer.js` に集約し、Chrome は offscreen adapter、Firefox は event page から呼びます。ブラウザ差を実行場所の選択へ閉じ込めることで出力ロジックを共有する代わりに、HTML の script 読み込み順と interface version の同期が必要です。

## スライスの逐次転送

画像断片を Service Worker に全保持せず Composer へ逐次渡し、Background のメモリピークを抑えます。最終 Canvas 自体は出力寸法に比例するため、edge と面積の上限、タイル分割、切り抜き時の `createImageBitmap` を使って資源使用量を制御します。

## Web Locks による排他

撮影中だけ生存する Web Locks を使い、Service Worker の停止とともに解放される設計を選んでいます。永続ストレージによる幽霊ロック回復は不要になりますが、Web Locks を提供する対象ブラウザを前提とします。

## 基本的な改変検知

PNG の IDAT ハッシュは一般的な画像編集・再保存を検出する軽量な仕組みです。外部サービスや鍵を必要としない一方、署名ではないため、検証値を含むメタデータごと作り直す攻撃には耐えません。
