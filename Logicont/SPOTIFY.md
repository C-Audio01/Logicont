# Spotifyと独自DSPの両立に関する調査
 
> 1.1.0では旧経路を廃止しました。以下は過去の調査記録です。現行の手順は [SHIZUKU-TEST.md](SHIZUKU-TEST.md) にあります。

> 追記　調査後に別経路を試験実装しました。[試験版の使い方と検証範囲](SHIZUKU-TEST.md)を参照してください。以下は実装前の調査記録です。

## 結論

端末上で再生するSpotifyの音声を、現在の独自DSPに必ず入力できる一般アプリ向けの公開APIは、確認した範囲では見つからなかった。Spotifyの実機再生は未検証。機種、Androidのバージョン、再生先、アプリの設定やバージョンによって結果が異なり得る。今回は既存の信号処理を維持した。

## Quveを調査して分かったこと

[Quveの調査対象版](https://github.com/nanbeimerco/Quve/tree/e3b53e124494ced86667d1823f44bb56f7238398) では、Shizukuで動作するサービスがAndroidのAudioPolicyを使い、対象の再生音を独自の音声処理へ振り向けている。通常の出力と加工後の出力が重ならないよう、対象音を排他的に扱い、自分の出力は入力から除外する。Logicontのように原音を別途ミュートする必要がない。前回の比較に含まれていなかった有力な候補である。

[サービス本体](https://github.com/nanbeimerco/Quve/blob/e3b53e124494ced86667d1823f44bb56f7238398/app/src/main/java/com/superglobalpeq/app/service/AudioLoopbackUserService.kt) とビルド設定を確認した。QuveはAndroid 13以降で、公開SDKに含まれない機能にも依存する。READMEには一部MediaTek端末の問題が記載されている。Spotifyの名前はテストデータに登場するが、Spotifyで実音を加工する結合試験の証拠にはならない。ユーザーからの動作情報と、今回コードから確認した内容は区別する。

### Logicontへの適用方針

- 既存方式を残し、権限と端末の対応を確認できた場合だけ別の入出力経路を選べる構成を検討する。既存のNativeDspProcessorと設定の受け渡しは維持する。QuveのEQへの置き換えは行わない。
- Quveの48 kHz・16ビット固定をそのまま採用しない。Logicontのサンプルレート設定と浮動小数点の経路を維持できるか調べる。内部演算が64ビットでも入出力の精度は別問題である。
- 二つの経路は同時に動かさない。Shizuku停止、権限喪失、出力先変更、プロセス終了時に通常再生へ戻ることを先に試験する。音声を保存せず、許可されたテスト信号で無音・二重再生・発振・遅延を確認する。
- 同一のテスト信号と設定で既存経路と比較した後、対象端末でSpotifyの端末内再生に対し、既存のVolumeを0 dBと−6 dBで切り替えて外部出力を測定する。BluetoothやUSB出力は別に判定する。以上は未実施。

### 利用条件

[LICENSE](https://github.com/nanbeimerco/Quve/blob/e3b53e124494ced86667d1823f44bb56f7238398/LICENSE) と [第三者の表示](https://github.com/nanbeimerco/Quve/blob/e3b53e124494ced86667d1823f44bb56f7238398/THIRD_PARTY_NOTICES.md) を確認。QuveはGPL v3。今回は方式の比較に限定し、ソース、画像、UI、ライブラリは取り込んでいない。将来コードを組み込んだ派生物を配布する場合は、著作権・変更表示、ライセンス添付、対応ソース提供、結合したプログラム全体へのGPL適用範囲と他の依存物の互換性を確認する。クレジットの追記だけでは足りない。

## Logicontの現状

1. MainActivity はキャプチャ開始時に録音許可を確認する。Shizuku連携時は ProjectMediaGranter が PROJECT_MEDIA の設定とDUMP権限の付与を試みる。標準の承認画面を使う経路もある。
2. AudioCaptureDspService が Android の再生音キャプチャで取得した音声を NativeDspProcessor に渡し、AudioTrack で再生する。ここで加工にはPCMの入力が必要になる。
3. AudioSessionMuter は再生セッションを調べ、DynamicsProcessing の入力ゲインを下げて原音との二重再生を防ぐ。セッション番号を取得しても音声サンプルは得られない。状態情報から検出する経路はキャプチャ禁止フラグを除外する。別の経路ではブロードキャストで通知されたセッションを先にミュートするため、入力が得られない場合に原音だけが消えないか実機で確認が必要。

## 候補の比較

| 方式 | 既存DSPの維持 | 制約 |
| --- | --- | --- |
| 現行の再生音キャプチャとShizuku | 入力を取得できれば維持可能 | 再生側のキャプチャ制限が適用される |
| Android標準のセッション別EQや圧縮 | 全FXの同一処理は不可 | 端末の対応と再生セッションに依存。任意の自作処理を登録する機能はない |
| Spotify Android SDK | DSPへの入力経路を確認できず | 公式説明は再生制御と曲情報の取得が中心 |
| 端末メーカーやOS開発者と協力して出力経路に独自処理を統合 | 既存アルゴリズムを移植できる可能性あり | 通常のAPK単体では完結せず、機種別開発や権利・音質・遅延の検証が必要 |

## 実機で切り分ける順序

耳を保護するため、ヘッドホンを外し小音量から開始する。まず端末本体で既知のキャプチャ可能なテスト音源を再生し、入出力レベルと原音の二重再生の有無を確認する。次に同じ出力先でSpotifyを端末内再生し、Shizuku連携の有無で入力レベル、ミュート状態、停止時の原音復帰を比較する。Spotify Connectの別端末再生は対象外。キャプチャ禁止の場合は無理にミュートせず、制限を尊重する。音声の保存や外部送信は不要。

## 一次資料

- [Androidの再生音キャプチャ条件](https://developer.android.com/media/platform/av-capture)
- [Shizukuの仕組み](https://shizuku.rikka.app/introduction/)
- [AndroidのDynamicsProcessing](https://developer.android.com/reference/android/media/audiofx/DynamicsProcessing)
- [Spotify Android SDK](https://developer.spotify.com/documentation/android)
