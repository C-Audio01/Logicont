#include <jni.h>
#include <memory>
#include <string>
#include <vector>

#include "OboeDspEngine.h"

namespace {
std::unique_ptr<acousticdsp::OboeDspEngine> gEngine;

acousticdsp::OboeDspEngine* ensureEngine() {
    if (!gEngine) {
        gEngine = std::make_unique<acousticdsp::OboeDspEngine>();
    }
    return gEngine.get();
}
}

extern "C" {

JNIEXPORT jboolean JNICALL
Java_com_acousticdsp_app_dsp_NativeDspBridge_nativeStart(
    JNIEnv* /*env*/, jobject /*thiz*/, jint sampleRateHz) {
    return ensureEngine()->start(sampleRateHz) ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT void JNICALL
Java_com_acousticdsp_app_dsp_NativeDspBridge_nativeStop(
    JNIEnv* /*env*/, jobject /*thiz*/) {
    if (gEngine) gEngine->stop();
}

JNIEXPORT void JNICALL
Java_com_acousticdsp_app_dsp_NativeDspBridge_nativeRestart(
    JNIEnv* /*env*/, jobject /*thiz*/, jint sampleRateHz) {
    ensureEngine()->restart(sampleRateHz);
}

JNIEXPORT void JNICALL
Java_com_acousticdsp_app_dsp_NativeDspBridge_nativeSetDspEnabled(
    JNIEnv* /*env*/, jobject /*thiz*/, jboolean enabled) {
    ensureEngine()->setDspEnabled(enabled == JNI_TRUE);
}

JNIEXPORT void JNICALL
Java_com_acousticdsp_app_dsp_NativeDspBridge_nativeSetMonitorSource(
    JNIEnv* /*env*/, jobject /*thiz*/, jint sourceOrdinal) {
    ensureEngine()->setMonitorSource(static_cast<acousticdsp::MonitorSource>(sourceOrdinal));
}

JNIEXPORT void JNICALL
Java_com_acousticdsp_app_dsp_NativeDspBridge_nativeSetPcmLoop(
    JNIEnv* env, jobject /*thiz*/, jfloatArray interleavedStereo) {
    if (!interleavedStereo) {
        ensureEngine()->setPcmLoopBuffer(nullptr, 0);
        return;
    }
    const jsize len = env->GetArrayLength(interleavedStereo);
    jfloat* ptr = env->GetFloatArrayElements(interleavedStereo, nullptr);
    ensureEngine()->setPcmLoopBuffer(ptr, len / 2);
    env->ReleaseFloatArrayElements(interleavedStereo, ptr, JNI_ABORT);
}

JNIEXPORT void JNICALL
Java_com_acousticdsp_app_dsp_NativeDspBridge_nativePushCaptureFrames(
    JNIEnv* env, jobject /*thiz*/, jfloatArray interleavedStereo, jint frameCount) {
    if (!interleavedStereo || frameCount <= 0) return;
    jfloat* ptr = env->GetFloatArrayElements(interleavedStereo, nullptr);
    ensureEngine()->pushCaptureFrames(ptr, frameCount);
    env->ReleaseFloatArrayElements(interleavedStereo, ptr, JNI_ABORT);
}

JNIEXPORT void JNICALL
Java_com_acousticdsp_app_dsp_NativeDspBridge_nativeUpdateEq(
    JNIEnv* env, jobject /*thiz*/,
    jfloat preGainDb,
    jfloatArray packedL, jint countL,
    jfloatArray packedR, jint countR) {
    acousticdsp::EqBankConfig cfg;
    cfg.preGainDb = preGainDb;

    if (packedL && countL > 0) {
        jfloat* ptrL = env->GetFloatArrayElements(packedL, nullptr);
        for (int i = 0; i < countL; ++i) {
            std::array<float, 76> blk{};
            std::memcpy(blk.data(), ptrL + i * 76, sizeof(float) * 76);
            cfg.peqL.push_back(blk);
        }
        env->ReleaseFloatArrayElements(packedL, ptrL, JNI_ABORT);
    }

    if (packedR && countR > 0) {
        jfloat* ptrR = env->GetFloatArrayElements(packedR, nullptr);
        for (int i = 0; i < countR; ++i) {
            std::array<float, 76> blk{};
            std::memcpy(blk.data(), ptrR + i * 76, sizeof(float) * 76);
            cfg.peqR.push_back(blk);
        }
        env->ReleaseFloatArrayElements(packedR, ptrR, JNI_ABORT);
    }

    ensureEngine()->updateEq(cfg);
}

JNIEXPORT void JNICALL
Java_com_acousticdsp_app_dsp_NativeDspBridge_nativeUpdateFxChain(
    JNIEnv* env, jobject /*thiz*/,
    jobjectArray typeNames,
    jbooleanArray enabledFlags,
    jlongArray paramHashes,
    jobjectArray paramArrays) {
    const jsize count = typeNames ? env->GetArrayLength(typeNames) : 0;
    std::vector<acousticdsp::FxChainNodeConfig> chain;
    chain.reserve(static_cast<size_t>(count));

    jboolean* enPtr = enabledFlags ? env->GetBooleanArrayElements(enabledFlags, nullptr) : nullptr;
    jlong* hashPtr = paramHashes ? env->GetLongArrayElements(paramHashes, nullptr) : nullptr;

    for (jsize i = 0; i < count; ++i) {
        auto jName = static_cast<jstring>(env->GetObjectArrayElement(typeNames, i));
        const char* cName = env->GetStringUTFChars(jName, nullptr);
        acousticdsp::FxChainNodeConfig node;
        node.typeName = cName ? cName : "";
        env->ReleaseStringUTFChars(jName, cName);
        env->DeleteLocalRef(jName);

        node.enabled = enPtr ? (enPtr[i] == JNI_TRUE) : true;
        node.paramsHash = hashPtr ? static_cast<uint32_t>(hashPtr[i]) : 0u;

        if (paramArrays) {
            auto jParams = static_cast<jfloatArray>(env->GetObjectArrayElement(paramArrays, i));
            if (jParams) {
                const jsize pLen = env->GetArrayLength(jParams);
                jfloat* pPtr = env->GetFloatArrayElements(jParams, nullptr);
                node.params.assign(pPtr, pPtr + pLen);
                env->ReleaseFloatArrayElements(jParams, pPtr, JNI_ABORT);
                env->DeleteLocalRef(jParams);
            }
        }
        chain.push_back(std::move(node));
    }

    if (enPtr) env->ReleaseBooleanArrayElements(enabledFlags, enPtr, JNI_ABORT);
    if (hashPtr) env->ReleaseLongArrayElements(paramHashes, hashPtr, JNI_ABORT);

    ensureEngine()->updateFxChain(chain);
}

JNIEXPORT jint JNICALL
Java_com_acousticdsp_app_dsp_NativeDspBridge_nativeGetKernelCount(JNIEnv*, jobject) {
    return ensureEngine()->getKernelCount();
}

JNIEXPORT jfloatArray JNICALL
Java_com_acousticdsp_app_dsp_NativeDspBridge_nativeGetSpectrumBins(JNIEnv* env, jobject) {
    float bins[64]{};
    ensureEngine()->copySpectrumBins(bins, 64);
    jfloatArray out = env->NewFloatArray(64);
    env->SetFloatArrayRegion(out, 0, 64, bins);
    return out;
}

JNIEXPORT jfloat JNICALL
Java_com_acousticdsp_app_dsp_NativeDspBridge_nativeGetGrDb(JNIEnv*, jobject) {
    return ensureEngine()->getEstimatedGrDb();
}

JNIEXPORT jint JNICALL
Java_com_acousticdsp_app_dsp_NativeDspBridge_nativeGetSampleRate(JNIEnv*, jobject) {
    return ensureEngine()->getActiveSampleRate();
}

} // extern "C"
