# Shizuku UserService (リフレクションおよびAIDL呼び出し維持のため必須)
-keep class com.acousticdsp.app.shizuku.AppOpsUserService { *; }
-keep class com.acousticdsp.app.shizuku.IAppOpsUserService { *; }
-keep class com.acousticdsp.app.shizuku.IAppOpsUserService$Stub { *; }
-keep class com.acousticdsp.app.shizuku.IAppOpsUserService$Stub$Proxy { *; }

# WebView JavascriptInterface メソッドの維持
-keepclassmembers class com.acousticdsp.app.bridge.WebAppBridge {
    @android.webkit.JavascriptInterface <methods>;
}
