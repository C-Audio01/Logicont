# Logicont 開発メモ

Android専用アプリ。画面は web/src の React をビルドし、MainActivity の WebView で assets/web/index.html を開く。WebAppBridge と BridgeScript が Android との間で設定や状態を受け渡す。web フォルダは必要。

## ビルド

この作業環境では /workspace で bash scratch/rebuild.sh を実行する。ログは scratch/build3.log。別環境では JDK 17、Android SDK 35、Build Tools 34.0.0、Gradle 8.9、Node.js 24 を用意し、プロジェクト直下で bash build-android.sh を実行する。依存関係の更新時には web で npm ci を先に実行する。出力先は app/build/outputs/apk/debug/app-debug.apk。

## 実装の所在

- App.tsx と components は最大32バンドのEQ、左右別設定、FXの追加・並べ替え・ロック・Section、プリセット、設定画面を管理する。設定とプリセットは端末内に保存する。データを残したい場合はアンインストール前に書き出す。
- web/src/data/fxCatalog.ts に117項目の定義とパラメーター範囲がある。Sectionや解析表示を含む。
- 1.1.0の他アプリ音声処理はAndroid 13以上のShizuku専用。SHIZUKU-TEST.md を参照。
- NativeDspProcessor.kt がステレオの音声を処理する。web/src/audio の試聴エンジンとは別なので、試聴結果だけでは端末の処理を検証できない。

## Android側で今後確認する箇所

- processStereo のEQ有効時は firStereo.process を呼ぶ。最小位相用の更新処理はあるが、実際の切り替えは要確認。
- RoomEQ は出力ゲインのみ。HeadphoneEQ、FiveBandFIRPEQ、GroupDelayEQ、GroupDelayPEQ は同じ処理でゲインが等倍になる。
- JustIntonation、ModeSwap、Swing と解析用10項目は音をそのまま通す実装。解析画面の動作は別途確認が必要。
- BassManagement、SoundFontPlayer、MultiChannelPanel、SpatialMapper、ChannelDivider、FIRCrossover は当該名称のままでは個別処理に分岐せず、音をそのまま通す。Section は後続モジュールをまとめて制御する。
- 上記の動作は既存コードの調査結果。今回DSP本体や設定範囲には変更を加えていない。

## 今回の修正と確認

- web/package.json の esbuild をVite互換の範囲に変更し、package-lock.json を作成。
- FxPipelineScreen.tsx の数値欄3箇所で既存の言語設定を渡すように修正。
- AudioCaptureDspService.kt のメーター情報で引用符を修正。処理エンジンがない場合はゲイン低減量と真空管の表示データを空のマップにする。
- TypeScript検査、画面ビルド、Androidデバッグビルド、APK署名検証、APK内の画面ファイルとビルド結果の一致を確認。
- JVM上でコンパイル済みのNativeDspProcessorに48 kHz、1 kHz、左右同一、1024フレームを入力。EQ無効、FX有効で117項目を1件ずつ指定し、例外がなく最終出力が有限値であることを確認。数値はVolumeのみ−6 dB、それ以外はカタログの初期値。Volumeの実測は約−6 dB。内部で非有限値を0に置換する処理があるため、途中計算や個別の音響特性までは保証しない。

## クレジット

Option 下部に Frieve EffeTune、Frieve-A、著作権表示、公式リポジトリのURLと開閉式のMITライセンス全文を追加。原文は https://github.com/Frieve-A/effetune/blob/main/LICENSE から web/src/licenses/Frieve-EffeTune.txt に保存し、画面に組み込んでいる。オフラインで閲覧可能。日本語と英語の両方で全文の一致をブラウザで確認した。

## Android 11での起動

仮想端末のWebView 83では、当初JavaScriptの構文エラーで上部以外が空白になった。vite.config.ts で出力をChrome 83向けに設定し、CSSのレイヤーに対応しない環境用のスタイルを追加。修正後のAPKを再インストールしてEQ画面を確認した。ソフトウェアエミュレーションでは起動コマンドがタイムアウトした後に画面が表示された。実機の起動時間やオーディオ性能を推定できる環境ではない。
