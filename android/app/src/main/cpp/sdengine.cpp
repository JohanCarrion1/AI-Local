// JNI wrapper around stable-diffusion.cpp. Lives in its own shared library because it carries a
// private (hidden-symbol) copy of ggml that must not clash with the one used by llama.cpp.
#include <jni.h>
#include <android/log.h>
#include <cstdlib>
#include <mutex>
#include <string>
#include <vector>
#include "stable-diffusion.h"

#define TAG "AurenSD"
static std::mutex gate;
static sd_ctx_t *ctx = nullptr;
static std::string last_error;
static JavaVM *vm = nullptr;
static jclass engine_class = nullptr;
static jmethodID progress_method = nullptr;

static std::string str(JNIEnv *env, jstring s) {
    if (!s) return "";
    const char *c = env->GetStringUTFChars(s, nullptr);
    std::string out(c ? c : "");
    if (c) env->ReleaseStringUTFChars(s, c);
    return out;
}

static void on_log(enum sd_log_level_t level, const char *text, void *) {
    __android_log_print(level >= SD_LOG_ERROR ? ANDROID_LOG_ERROR : ANDROID_LOG_INFO, TAG, "%s", text);
}

static void on_progress(int step, int steps, float, void *) {
    if (!vm || !engine_class || !progress_method) return;
    JNIEnv *env = nullptr;
    bool attached = false;
    if (vm->GetEnv(reinterpret_cast<void **>(&env), JNI_VERSION_1_6) != JNI_OK) {
        if (vm->AttachCurrentThread(&env, nullptr) != JNI_OK) return;
        attached = true;
    }
    env->CallStaticVoidMethod(engine_class, progress_method, step, steps);
    if (env->ExceptionCheck()) env->ExceptionClear();
    if (attached) vm->DetachCurrentThread();
}

extern "C" JNIEXPORT jint JNICALL JNI_OnLoad(JavaVM *jvm, void *) {
    vm = jvm;
    JNIEnv *env = nullptr;
    if (jvm->GetEnv(reinterpret_cast<void **>(&env), JNI_VERSION_1_6) != JNI_OK) return JNI_ERR;
    jclass local = env->FindClass("com/ailocal/app/ImageEngine");
    if (!local) return JNI_ERR;
    engine_class = static_cast<jclass>(env->NewGlobalRef(local));
    progress_method = env->GetStaticMethodID(engine_class, "onProgress", "(II)V");
    sd_set_log_callback(on_log, nullptr);
    sd_set_progress_callback(on_progress, nullptr);
    return JNI_VERSION_1_6;
}

extern "C" JNIEXPORT jstring JNICALL Java_com_ailocal_app_ImageEngine_nativeLoad(
    JNIEnv *env, jclass, jstring model, jstring diffusion, jstring clip_l, jstring t5, jstring vae,
    jint threads, jboolean flash) {
    std::lock_guard<std::mutex> lock(gate);
    if (ctx) { free_sd_ctx(ctx); ctx = nullptr; }
    std::string m = str(env, model), d = str(env, diffusion), cl = str(env, clip_l), t = str(env, t5), v = str(env, vae);
    sd_ctx_params_t p;
    sd_ctx_params_init(&p);
    p.model_path = m.c_str();
    p.diffusion_model_path = d.c_str();
    p.clip_l_path = cl.c_str();
    p.t5xxl_path = t.c_str();
    p.vae_path = v.c_str();
    p.n_threads = threads > 0 ? threads : sd_get_num_physical_cores();
    p.vae_decode_only = true;
    p.free_params_immediately = true;
    p.enable_mmap = true;
    p.offload_params_to_cpu = false;
    p.keep_clip_on_cpu = true;
    p.keep_vae_on_cpu = true;
    p.diffusion_flash_attn = flash;
    ctx = new_sd_ctx(&p);
    if (!ctx) {
        return env->NewStringUTF("No se pudo cargar el modelo de imágenes (¿memoria insuficiente o archivo dañado?).");
    }
    return env->NewStringUTF("");
}

extern "C" JNIEXPORT jintArray JNICALL Java_com_ailocal_app_ImageEngine_nativeGenerate(
    JNIEnv *env, jclass, jstring prompt, jstring negative, jint width, jint height, jint steps,
    jfloat cfg, jlong seed) {
    std::lock_guard<std::mutex> lock(gate);
    last_error.clear();
    if (!ctx) { last_error = "No hay modelo de imágenes cargado."; return nullptr; }
    std::string pr = str(env, prompt), ng = str(env, negative);
    sd_img_gen_params_t g;
    sd_img_gen_params_init(&g);
    g.prompt = pr.c_str();
    g.negative_prompt = ng.c_str();
    g.width = width;
    g.height = height;
    g.seed = seed;
    g.batch_count = 1;
    g.sample_params.sample_steps = steps;
    g.sample_params.guidance.txt_cfg = cfg;
    g.sample_params.sample_method = sd_get_default_sample_method(ctx);
    g.sample_params.scheduler = sd_get_default_scheduler(ctx, g.sample_params.sample_method);
    g.vae_tiling_params = {true, 0, 0, 0.5f, 0.0f, 0.0f};
    sd_image_t *images = generate_image(ctx, &g);
    if (!images || !images[0].data) {
        last_error = "El motor no pudo generar la imagen.";
        free(images);
        return nullptr;
    }
    sd_image_t img = images[0];
    const size_t n = static_cast<size_t>(img.width) * img.height;
    std::vector<jint> out(2 + n);
    out[0] = img.width;
    out[1] = img.height;
    for (size_t i = 0; i < n; i++) {
        const uint8_t *px = img.data + i * img.channel;
        const uint8_t r = px[0], gch = img.channel > 1 ? px[1] : px[0], b = img.channel > 2 ? px[2] : px[0];
        out[2 + i] = static_cast<jint>(0xFF000000u | (uint32_t(r) << 16) | (uint32_t(gch) << 8) | b);
    }
    free(img.data);
    free(images);
    jintArray result = env->NewIntArray(static_cast<jsize>(out.size()));
    if (result) env->SetIntArrayRegion(result, 0, static_cast<jsize>(out.size()), out.data());
    return result;
}

extern "C" JNIEXPORT jstring JNICALL Java_com_ailocal_app_ImageEngine_nativeError(JNIEnv *env, jclass) {
    std::lock_guard<std::mutex> lock(gate);
    return env->NewStringUTF(last_error.c_str());
}

extern "C" JNIEXPORT void JNICALL Java_com_ailocal_app_ImageEngine_nativeFree(JNIEnv *, jclass) {
    std::lock_guard<std::mutex> lock(gate);
    if (ctx) { free_sd_ctx(ctx); ctx = nullptr; }
}
