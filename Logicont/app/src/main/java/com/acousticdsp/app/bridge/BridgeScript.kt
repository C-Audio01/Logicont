package com.acousticdsp.app.bridge

/**
 * Web 側 `src/bridge/hostBridge.ts` が期待する `window.AcousticDspHost` および
 * `window.AndroidDsp` を React マウント前に構築する Document-Start JS シム。
 */
object BridgeScript {
    const val DOCUMENT_START_JS: String = """
(function() {
  if (window.AcousticDspHost) return;
  var native = window._AcousticDspNative;
  if (!native) return;

  window.AndroidDsp = {
    isShizukuConnected: function() {
      try { return !!native.isShizukuConnected(); } catch (e) { return false; }
    }
  };

  window.AcousticDspHost = {
    getEnvironmentInfo: function() {
      try {
        var raw = native.getEnvironmentInfoJson();
        return raw ? JSON.parse(raw) : null;
      } catch (e) {
        return null;
      }
    },
    getAnalyzerSnapshot: function() {
      try {
        var raw = native.getAnalyzerSnapshotJson();
        return raw ? JSON.parse(raw) : null;
      } catch (e) {
        return null;
      }
    },
    onDspStateChanged: function(snapshot) {
      try {
        native.onDspStateChanged(JSON.stringify(snapshot));
      } catch (e) {}
    },
    onSettingsChanged: function(settings) {
      try {
        native.onSettingsChanged(JSON.stringify(settings));
      } catch (e) {}
    },
    saveTextFile: function(payload) {
      try {
        if (!payload) return false;
        return !!native.saveTextFile(
          String(payload.filename || 'preset.txt'),
          String(payload.mimeType || 'text/plain;charset=utf-8'),
          String(payload.text || '')
        );
      } catch (e) {
        return false;
      }
    },
    saveBinaryFile: function(payload) {
      try {
        var bytes = payload && payload.bytes;
        if (!bytes || typeof bytes.length !== 'number') return false;
        var tid = native.beginBinarySave(
          String(payload.filename || 'export.wav'),
          String(payload.mimeType || 'application/octet-stream')
        );
        if (!tid) return false;
        var CHUNK = 262144;
        for (var off = 0; off < bytes.length; off += CHUNK) {
          var end = Math.min(bytes.length, off + CHUNK);
          var slice = bytes.subarray(off, end);
          var bin = '';
          for (var j = 0; j < slice.length; j += 16384) {
            var sub = slice.subarray(j, Math.min(slice.length, j + 16384));
            bin += String.fromCharCode.apply(null, sub);
          }
          native.appendBinaryChunk(tid, btoa(bin));
        }
        return !!native.finishBinarySave(tid);
      } catch (e) {
        return false;
      }
    }
  };
})();
"""
}
