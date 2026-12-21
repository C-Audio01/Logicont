# Shizuku UserService (リフレクションおよびAIDL呼び出し維持のため必須)

# WebView JavascriptInterface メソッドの維持
-keepclassmembers class com.acousticdsp.app.bridge.WebAppBridge {
    @android.webkit.JavascriptInterface <methods>;
}
-keep class com.acousticdsp.app.shizuku.RouteInputService { *; }
