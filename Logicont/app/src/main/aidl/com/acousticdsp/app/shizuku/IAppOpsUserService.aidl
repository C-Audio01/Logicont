package com.acousticdsp.app.shizuku;

interface IAppOpsUserService {
    // Shizuku サーバー規約の破棄トランザクション番号 (16777114 固定)
    void destroy() = 16777114;

    int grantProjectMedia(String packageName, int userId) = 1;
    boolean isProjectMediaAllowed(String packageName, int userId) = 2;
    int grantDumpPermission(String packageName, int userId) = 3;
    String dumpAudioPlayback() = 4;
}
