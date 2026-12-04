# 証跡・撮影範囲の不変条件

[DESIGN.md](../../DESIGN.md) から分離した、証跡の信頼性と撮影範囲に関する不変条件です。

## 証跡とピクセルの不変条件

- 保存対象は `captureVisibleTab` が取得した実ピクセルとし、ブラウザが描画していないカーソル、注釈、矢印、任意画像を後から合成しない。
- ブラーやモザイクで元ピクセルを不可逆変換しない。
- 利用者が追加を選択したタイムスタンプと左下固定テキストだけを明示的な例外とする。
- PNG iTXt には拡張機能 version、メタデータ生成時の UTC 時刻、timezone offset、クエリとハッシュを除いた URL、ページ title、IDAT 結合バイト列の SHA-256 を記録する。
- `docs/verify-evidence.js` は埋め込み値と現在の IDAT を比較する。メタデータ自体を書き換えられる攻撃者への真正性保証は行わない。

## 撮影範囲とページ状態の不変条件

- ページ全体撮影の末尾は開始時点の scroll range で固定する。撮影中の動的拡張は警告するが、計画を伸ばさない。
- `position: fixed` は重複写り込みを避けるため一時退避し、open Shadow DOM 内も探索する。closed Shadow DOM はアクセス不能なため対象外とする。
- `position: sticky` は表や記事の見出しまで消す副作用を避けるため退避しない。
- Content controller は挙動世代を `CONTROLLER_VERSION` として公開する。再注入時は同一版を含む既存 controller を dispose してページ状態を復元してから、新しい controller へ置き換える。
- 複数スライス中は対象タブが継続して同じ window の active tab で、ページ identity・viewport・DPR が計画時から変わらず、実スクロール位置が計画値と一致することを要求する。`scroll-snap` などで計画位置へ到達できない場合は、不正確な連結画像を成功扱いせず中止する。一度でも別タブへ切り替えた activity guard は、対象タブへ戻っても失効状態を維持する。
