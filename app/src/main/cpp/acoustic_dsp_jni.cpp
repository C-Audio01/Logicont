#include <cstring>
#include <jni.h>
#include <memory>
#include <string>
#include <vector>
#include "OboeDspEngine.h"

namespace {
std::unique_ptr<acousticdsp::OboeDspEngine> gEngine;
acousticdsp::OboeDspEngine* ensureEngine() {
    if (!gEngine) gEngine = std::make_unique<acousticdsp::OboeDspEngine>();
    return gEngine.get();
}
}

extern "C" {
JNIEXPORT jboolean JNICALL Java_com_acousticdsp_app_dsp_NativeDspBridge_nativeStart(JNIEnv*, jobject, jint sr) { return ensureEngine()->start(sr) ? JNI_TRUE : JNI_FALSE; }
JNIEXPORT void JNICALL Java_com_acousticdsp_app_dsp_NativeDspBridge_nativeStop(JNIEnv*, jobject) { if (gEngine) gEngine->stop(); }
JNIEXPORT void JNICALL Java_com_acousticdsp_app_dsp_NativeDspBridge_nativeRestart(JNIEnv*, jobject, jint sr) { ensureEngine()->restart(sr); }
JNIEXPORT void JNICALL Java_com_acousticdsp_app_dsp_NativeDspBridge_nativeSetDspEnabled(JNIEnv*, jobject, jboolean en) { ensureEngine()->setDspEnabled(en == JNI_TRUE); }
JNIEXPORT void JNICALL Java_com_acousticdsp_app_dsp_NativeDspBridge_nativeSetMonitorSource(JNIEnv*, jobject, jint s) { ensureEngine()->setMonitorSource(static_cast<acousticdsp::MonitorSource>(s)); }

JNIEXPORT void JNICALL Java_com_acousticdsp_app_dsp_NativeDspBridge_nativeSetPcmLoop(JNIEnv* env, jobject, jfloatArray arr) {
    if (!arr) { ensureEngine()->setPcmLoopBuffer(nullptr, 0); return; }
    const jsize len = env->GetArrayLength(arr);
    jfloat* ptr = env->GetFloatArrayElements(arr, nullptr);
    ensureEngine()->setPcmLoopBuffer(ptr, len / 2);
    env->ReleaseFloatArrayElements(arr, ptr, JNI_ABORT);
}

JNIEXPORT void JNICALL Java_com_acousticdsp_app_dsp_NativeDspBridge_nativePushCaptureFrames(JNIEnv* env, jobject, jfloatArray arr, jint frames) {
    if (!arr || frames <= 0) return;
    jfloat* ptr = env->GetFloatArrayElements(arr, nullptr);
    ensureEngine()->pushCaptureFrames(ptr, frames);
    env->ReleaseFloatArrayElements(arr, ptr, JNI_ABORT);
}

JNIEXPORT void JNICALL Java_com_acousticdsp_app_dsp_NativeDspBridge_nativeClearCaptureBuffer(JNIEnv*, jobject) {
    ensureEngine()->clearCaptureBuffer();
}

JNIEXPORT void JNICALL Java_com_acousticdsp_app_dsp_NativeDspBridge_nativeUpdateEq(JNIEnv* env, jobject, jfloat pre, jfloatArray pL, jint cL, jfloatArray pR, jint cR) {
    acousticdsp::EqBankConfig cfg; cfg.preGainDb = pre;
    if (pL && cL > 0) {
        jfloat* ptr = env->GetFloatArrayElements(pL, nullptr);
        for (int i = 0; i < cL; ++i) { std::array<float, 76> b{}; std::memcpy(b.data(), ptr + i * 76, sizeof(float) * 76); cfg.peqL.push_back(b); }
        env->ReleaseFloatArrayElements(pL, ptr, JNI_ABORT);
    }
    if (pR && cR > 0) {
        jfloat* ptr = env->GetFloatArrayElements(pR, nullptr);
        for (int i = 0; i < cR; ++i) { std::array<float, 76> b{}; std::memcpy(b.data(), ptr + i * 76, sizeof(float) * 76); cfg.peqR.push_back(b); }
        env->ReleaseFloatArrayElements(pR, ptr, JNI_ABORT);
    }
    ensureEngine()->updateEq(cfg);
}

JNIEXPORT void JNICALL Java_com_acousticdsp_app_dsp_NativeDspBridge_nativeUpdateFxChain(JNIEnv* env, jobject, jobjectArray names, jbooleanArray ens, jlongArray hashes, jobjectArray arrays) {
    const jsize count = names ? env->GetArrayLength(names) : 0;
    std::vector<acousticdsp::FxChainNodeConfig> chain; chain.reserve(static_cast<size_t>(count));
    jboolean* enP = ens ? env->GetBooleanArrayElements(ens, nullptr) : nullptr;
    jlong* hP = hashes ? env->GetLongArrayElements(hashes, nullptr) : nullptr;
    for (jsize i = 0; i < count; ++i) {
        auto jN = static_cast<jstring>(env->GetObjectArrayElement(names, i));
        const char* cN = env->GetStringUTFChars(jN, nullptr);
        acousticdsp::FxChainNodeConfig node; node.typeName = cN ? cN : "";
        env->ReleaseStringUTFChars(jN, cN); env->DeleteLocalRef(jN);
        node.enabled = enP ? (enP[i] == JNI_TRUE) : true;
        node.paramsHash = hP ? static_cast<uint32_t>(hP[i]) : 0u;
        if (arrays) {
            auto jP = static_cast<jfloatArray>(env->GetObjectArrayElement(arrays, i));
            if (jP) {
                jfloat* pP = env->GetFloatArrayElements(jP, nullptr);
                node.params.assign(pP, pP + env->GetArrayLength(jP));
                env->ReleaseFloatArrayElements(jP, pP, JNI_ABORT); env->DeleteLocalRef(jP);
            }
        }
        chain.push_back(std::move(node));
    }
    if (enP) env->ReleaseBooleanArrayElements(ens, enP, JNI_ABORT);
    if (hP) env->ReleaseLongArrayElements(hashes, hP, JNI_ABORT);
    ensureEngine()->updateFxChain(chain);
}

JNIEXPORT jint JNICALL Java_com_acousticdsp_app_dsp_NativeDspBridge_nativeGetKernelCount(JNIEnv*, jobject) { return ensureEngine()->getKernelCount(); }
JNIEXPORT jint JNICALL Java_com_acousticdsp_app_dsp_NativeDspBridge_nativeGetActiveFxHandleCount(JNIEnv*, jobject) { return ensureEngine()->getActiveFxHandleCount(); }
JNIEXPORT jfloatArray JNICALL Java_com_acousticdsp_app_dsp_NativeDspBridge_nativeGetSpectrumBins(JNIEnv* env, jobject) {
    float bins[64]{}; ensureEngine()->copySpectrumBins(bins, 64);
    jfloatArray out = env->NewFloatArray(64); env->SetFloatArrayRegion(out, 0, 64, bins); return out;
}
JNIEXPORT jfloat JNICALL Java_com_acousticdsp_app_dsp_NativeDspBridge_nativeGetGrDb(JNIEnv*, jobject) { return ensureEngine()->getEstimatedGrDb(); }
JNIEXPORT jint JNICALL Java_com_acousticdsp_app_dsp_NativeDspBridge_nativeGetSampleRate(JNIEnv*, jobject) { return ensureEngine()->getActiveSampleRate(); }
}
