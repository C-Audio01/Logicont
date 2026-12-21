# DSP再検算

検算ZIPの before にユーザー提供のJavaテストと registry.json、after に測定結果がある。アプリのビルドには検算ZIPは不要。検算はJDK 17・Kotlin標準ライブラリ・org.json 20240303を使用。比較元は提供資料の1.1.2。Modesの比較のみ作業開始時に退避したクラスを使用した。

1. Logicontで bash build-android.sh を実行する。デバッグ署名鍵はソースに含めない。
2. 空の試験用ディレクトリに before の *.java、registry.json、compare_eq.py とこのフォルダの *.java をコピーする。CLASSPATH にカレントディレクトリ、Logicont/app/build/tmp/kotlin-classes/debug、kotlin-stdlib、org.json のJARを含める。javac *.java でまとめてコンパイルする。fx-types.txt は after からコピーする。
3. EqAudit、EqFull、EqRates、EqStereo、DynAudit、FxAudit、FxSweep、FxUiOptions、FxFollow、FxIrAudit、SlopeAudit、SpecialAudit、PeqChartAudit、Impulse、Response、Extra、Modes、TubeCheck、RoutePcmCheck をそれぞれ java クラス名 で起動する。標準出力と生成ファイルを記録する。EqAudit と EqFull の後で python compare_eq.py を実行する。NumPyが必要。checks/analyzer.sh はLogicontプロジェクトで実行する。
4. 画面試験にはChromiumとPython Playwrightが必要。作業ディレクトリ直下にLogicontとscratch/postを置く。python -m http.server 4173 --bind 127.0.0.1 --directory Logicont/web/dist を起動し、別の端末で python Logicont/checks/browser.py を実行する。生成したJSONを試験用ディレクトリにコピーして java UiOutput を実行する。ブラウザのAndroid受信口はテスト用。実機の音声サービスを使う手順ではない。
