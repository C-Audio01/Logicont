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
    loadIrPcm: function(moduleId, sampleRateHz, leftBase64, rightBase64) {
      try {
        return !!native.loadIrPcm(
          String(moduleId || ''),
          Number(sampleRateHz || 48000),
          String(leftBase64 || ''),
          String(rightBase64 || '')
        );
      } catch (e) {
        return false;
      }
    },
    loadCtcMatrixPcm: function(moduleId, sampleRateHz, llB64, lrB64, rlB64, rrB64) {
      try {
        return !!native.loadCtcMatrixPcm(
          String(moduleId || ''),
          Number(sampleRateHz || 48000),
          String(llB64 || ''),
          String(lrB64 || ''),
          String(rlB64 || ''),
          String(rrB64 || '')
        );
      } catch (e) {
        return false;
      }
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
    httpPostJson: function(payload) {
      return new Promise(function(resolve) {
        try {
          if (!payload || !payload.url) {
            resolve({ ok: false, status: 0, body: '', error: 'Missing URL' });
            return;
          }
          var headersStr = JSON.stringify(payload.headers || {});
          var bodyStr = typeof payload.body === 'string' ? payload.body : JSON.stringify(payload.body || {});
          if (typeof native.httpPostJsonAsync === 'function') {
            if (!window.__logicontHttpPending) {
              window.__logicontHttpPending = {};
              window.__logicontHttpSeq = 0;
              window.__logicontHttpCb = function(id, raw) {
                var cb = window.__logicontHttpPending[id];
                if (!cb) return;
                delete window.__logicontHttpPending[id];
                try {
                  cb(raw ? JSON.parse(raw) : { ok: false, status: 0, body: '', error: 'Empty response' });
                } catch (e) {
                  cb({ ok: false, status: 0, body: '', error: String(e && e.message ? e.message : e) });
                }
              };
            }
            var reqId = 'r_' + (++window.__logicontHttpSeq) + '_' + Date.now();
            var timer = setTimeout(function() {
              if (window.__logicontHttpPending[reqId]) {
                delete window.__logicontHttpPending[reqId];
                resolve({ ok: false, status: 0, body: '', error: 'Request timed out (35s)' });
              }
            }, 35000);
            window.__logicontHttpPending[reqId] = function(result) {
              clearTimeout(timer);
              resolve(result);
            };
            native.httpPostJsonAsync(reqId, String(payload.url || ''), headersStr, bodyStr);
            return;
          }
          var raw = native.httpPostJson(String(payload.url || ''), headersStr, bodyStr);
          resolve(raw ? JSON.parse(raw) : { ok: false, status: 0, body: '', error: 'Empty response' });
        } catch (e) {
          resolve({ ok: false, status: 0, body: '', error: String(e && e.message ? e.message : e) });
        }
      });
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
