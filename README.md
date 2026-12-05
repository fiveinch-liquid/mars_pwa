# マルスシミュレーター

JR の普通乗車券の運賃と、みどりの窓口のマルス端末で発券したときの券面（85mm／120mm 券・経由印字・接続駅符号・
幹在識別記号など）を、ブラウザだけで試算する非公式の PWA です。

https://mars.shinadan.com/

## できること

- 発駅・着駅・経由（路線だけでもよい。接続駅は補完）から、運賃と有効期間を計算
- マルス券の判定（85mm／120mm 券、接続駅符号、経由印字とあふれ、マルス端末で発券できない場合）と券面の見本
- 小児・学割・障害者割引、補正禁止
- 窓口でオペレーターに伝えやすい入力メモ（経路入力・カナコード入力・経路自動案内）
- 設定の保存・読み出し（JSON ファイル）
- 一度開けばオフラインでも動作。ホーム画面に追加してアプリとして使える。新しい版が公開されると画面に知らせる

## 注意

非公式のシミュレーターです。運賃・発券の可否・券面には推定が含まれます（判定の一覧の「判定に確信がない点」）。
実際の発売は駅でご確認ください。

## 仕組み

計算は Python で書かれていて、[Pyodide](https://pyodide.org/)（WebAssembly で動く CPython）を使って Web Worker の中で
動かしています（`py/marsapp.zip`）。画面は HTML と JavaScript です。

手元で動かすには、このディレクトリで静的ファイルのサーバーを立てて開きます。

```bash
python -m http.server 8765    # http://localhost:8765/
```

## 出典

- 運賃計算: MARS for Web（https://mars4web.vercel.app/ ）のロジックの再実装
- マルス券の判定: kiha54500 氏「マルス券の接続駅の磁気符号」（https://kiha54500.topaz.ne.jp/ ）、
  「JRの切符収集情報ライブラリー」（https://mars.travel.coocan.jp/ ）の調査

## ライセンス

GNU General Public License v3.0（[LICENSE](LICENSE)）。
`pyodide/` 以下は Pyodide（Mozilla Public License 2.0）などの第三者のソフトウェアです（[NOTICE.md](NOTICE.md)）。
