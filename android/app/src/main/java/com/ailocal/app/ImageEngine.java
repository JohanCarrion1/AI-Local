package com.ailocal.app;

import android.graphics.Bitmap;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;

/** Local text-to-image (stable-diffusion.cpp). CPU only; one image at a time. */
final class ImageEngine {
  interface Progress {
    void step(int step, int steps);
  }

  private static volatile Progress progress;
  private static boolean loaded;
  private static String loadError = "";

  static synchronized boolean available() {
    if (!loaded && loadError.isEmpty()) {
      try {
        System.loadLibrary("auren_sd");
        loaded = true;
      } catch (Throwable e) {
        loadError = "Este dispositivo no puede generar imágenes: " + e.getMessage();
      }
    }
    return loaded && cpuOk();
  }

  static String unavailableReason() {
    if (!loadError.isEmpty()) return loadError;
    if (!cpuOk()) return "Este procesador no tiene las instrucciones necesarias (dotprod/fp16).";
    return "";
  }

  private static boolean cpuOk() {
    if (!android.os.Build.SUPPORTED_ABIS[0].equals("arm64-v8a")) return true;
    try (java.io.BufferedReader r = new java.io.BufferedReader(new java.io.FileReader("/proc/cpuinfo"))) {
      String line;
      while ((line = r.readLine()) != null)
        if (line.startsWith("Features")) return line.contains("asimddp") && line.contains("fphp");
    } catch (IOException ignored) {
    }
    return true;
  }

  static void onProgress(int step, int steps) {
    Progress p = progress;
    if (p != null) p.step(step, steps);
  }

  static native String nativeLoad(
      String model, String diffusion, String clipL, String t5, String vae, int threads, boolean flash);

  static native int[] nativeGenerate(
      String prompt, String negative, int width, int height, int steps, float cfg, long seed);

  static native String nativeError();

  static native void nativeFree();

  static void load(String model, String diffusion, String clipL, String t5, String vae) throws IOException {
    if (!available()) throw new IOException(unavailableReason());
    String error =
        nativeLoad(
            model == null ? "" : model,
            diffusion == null ? "" : diffusion,
            clipL == null ? "" : clipL,
            t5 == null ? "" : t5,
            vae == null ? "" : vae,
            Math.max(2, Math.min(8, Runtime.getRuntime().availableProcessors() - 1)),
            true);
    if (!error.isEmpty()) throw new IOException(error);
  }

  static void generate(
      String prompt, String negative, int width, int height, int steps, float cfg, long seed, File out, Progress p)
      throws IOException {
    progress = p;
    try {
      int[] px = nativeGenerate(prompt, negative, width, height, steps, cfg, seed);
      if (px == null) throw new IOException(nativeError());
      Bitmap bmp = Bitmap.createBitmap(px, 2, px[0], px[0], px[1], Bitmap.Config.ARGB_8888);
      try (FileOutputStream o = new FileOutputStream(out)) {
        bmp.compress(Bitmap.CompressFormat.PNG, 100, o);
      } finally {
        bmp.recycle();
      }
    } finally {
      progress = null;
    }
  }

  static void free() {
    if (loaded) nativeFree();
  }
}
