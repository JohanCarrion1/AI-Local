package com.ailocal.app;

import android.app.*;
import android.content.*;
import android.database.Cursor;
import android.graphics.*;
import android.net.Uri;
import android.os.*;
import android.security.keystore.*;
import android.util.Base64;
import android.webkit.*;
import androidx.webkit.WebViewAssetLoader;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.security.*;
import java.util.*;
import java.util.concurrent.*;
import javax.crypto.*;
import javax.crypto.spec.GCMParameterSpec;
import org.json.*;

public class MainActivity extends Activity {
  private WebView web;
  private JSONArray models;
  private final ExecutorService io = Executors.newSingleThreadExecutor();
  private android.content.SharedPreferences prefs;
  private DownloadManager dm;
  private volatile String active = "", token = "";
  private volatile int activeContext = 0;
  private String pickerSessionId = "";
  private String pickerPurpose = "";
  private File pendingImage;
  private int pickerLimit = 16000;
  private String exportContent = null, exportFormat = "";
  private volatile boolean busy = false;
  private volatile InferenceService inferenceService;
  private boolean bound, visible;
  private final InferenceService.Listener inferenceListener =
      state -> {
        active = state.optString("active");
        activeContext = state.optInt("activeContext");
        busy = state.optBoolean("busy");
        event("inference", state);
      };
  private final ServiceConnection serviceConnection =
      new ServiceConnection() {
        @Override
        public void onServiceConnected(ComponentName name, IBinder binder) {
          inferenceService = ((InferenceService.LocalBinder) binder).service();
          if (visible) inferenceService.listen(inferenceListener);
          snapshot();
        }

        @Override
        public void onServiceDisconnected(ComponentName name) {
          inferenceService = null;
          active = "";
          activeContext = 0;
          busy = false;
        }
      };
  private boolean destroyed = false;
  private boolean rendererLost = false, rendererRecovering = false;
  // Static so a crash loop is still detected across the recreated Activity instance.
  private static long lastRendererRecovery = -1;
  private String interruptedLoad = "";
  private final Handler handler = new Handler(Looper.getMainLooper());
  private long lastResourceRefresh = 0;
  private final Runnable ticker =
      new Runnable() {
        public void run() {
          if (!destroyed) {
            // Recover missed WebView callbacks without queuing behind downloads/GitHub.
            if (inferenceService != null && inferenceService.isBusy())
              event("inference", inferenceService.snapshot());
            io.execute(
                () -> {
                  try {
                    downloads();
                    if (SystemClock.elapsedRealtime() - lastResourceRefresh >= 10000) {
                      event("resources", resourceSample());
                      lastResourceRefresh = SystemClock.elapsedRealtime();
                    }
                  } catch (Exception e) {
                    event("error", e.getMessage());
                  }
                });
            handler.postDelayed(this, 2000);
          }
        }
      };

  @Override
  public void onCreate(Bundle state) {
    super.onCreate(state);
    if (state != null) {
      pickerSessionId = state.getString("pickerSessionId", "");
      pickerPurpose = state.getString("pickerPurpose", "");
      pickerLimit = state.getInt("pickerLimit",16000);
      exportContent = state.getString("exportContent");
      exportFormat = state.getString("exportFormat", "");
    }
    prefs = getSharedPreferences("local", MODE_PRIVATE);
    dm = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
    recoverInterruptedLoad();
    try {
      models = ModelStore.catalog(this);
    } catch (Exception e) {
      models = new JSONArray();
    }
    try {
      token = readToken();
    } catch (Exception e) {
      prefs.edit().remove("token").remove("iv").apply();
      token = "";
    }
    web = new WebView(this);
    // Insets belong on a parent ViewGroup: WebView padding does not reliably
    // move its HTML viewport or fixed-position navigation on Android 15+.
    androidx.core.view.WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
    android.widget.FrameLayout safeArea = new android.widget.FrameLayout(this);
    safeArea.setTag("safe-area");
    web.setTag("app-webview");
    safeArea.setBackgroundColor(Color.rgb(25, 24, 23));
    safeArea.addView(
        web,
        new android.widget.FrameLayout.LayoutParams(
            android.view.ViewGroup.LayoutParams.MATCH_PARENT,
            android.view.ViewGroup.LayoutParams.MATCH_PARENT));
    androidx.core.view.ViewCompat.setOnApplyWindowInsetsListener(
        safeArea,
        (view, insets) -> {
          androidx.core.graphics.Insets bars =
              insets.getInsets(
                  androidx.core.view.WindowInsetsCompat.Type.systemBars()
                      | androidx.core.view.WindowInsetsCompat.Type.displayCutout());
          androidx.core.graphics.Insets ime =
              insets.getInsets(androidx.core.view.WindowInsetsCompat.Type.ime());
          int breathingRoom = Math.round(8 * getResources().getDisplayMetrics().density);
          view.setPadding(
              bars.left, bars.top + breathingRoom, bars.right, Math.max(bars.bottom, ime.bottom));
          return androidx.core.view.WindowInsetsCompat.CONSUMED;
        });
    setContentView(safeArea);
    androidx.core.view.ViewCompat.requestApplyInsets(safeArea);
    web.setBackgroundColor(Color.rgb(25, 24, 23));
    web.getSettings().setJavaScriptEnabled(true);
    web.getSettings().setDomStorageEnabled(true);
    web.getSettings().setCacheMode(WebSettings.LOAD_NO_CACHE);
    web.getSettings().setAllowFileAccess(false);
    web.getSettings().setAllowContentAccess(false);
    web.getSettings().setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
    new java.io.File(getFilesDir(), "gen").mkdirs();
    WebViewAssetLoader loader =
        new WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
            .addPathHandler(
                "/gen/",
                new WebViewAssetLoader.InternalStoragePathHandler(
                    this, new java.io.File(getFilesDir(), "gen")))
            .build();
    web.setWebViewClient(
        new WebViewClient() {
          @Override
          public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
            return loader.shouldInterceptRequest(r.getUrl());
          }

          @Override
          public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
            return true;
          }

          @Override
          public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail detail) {
            // The WebView renderer is a separate process that Android reclaims first when RAM
            // is tight, which a multi-GB model makes likely while the app is in the background.
            // Returning false would crash this whole process, taking the loaded model and the
            // response in progress with it. The inference service lives in this process, so
            // only the UI is rebuilt and then reattaches to the running job.
            android.util.Log.w("Milo", "WebView renderer gone; crashed=" + detail.didCrash());
            if (destroyed) return true;
            rendererLost = true;
            if (visible) handler.post(MainActivity.this::recoverWebView);
            return true;
          }

          @Override
          public void onPageFinished(WebView v, String u) {
            if (u.equals("https://appassets.androidplatform.net/assets/index.html"))
              io.execute(
                  () -> {
                    snapshot();
                    if (!interruptedLoad.isEmpty()) {
                      event("notice", interruptedLoad);
                      interruptedLoad = "";
                    }
                  });
          }
        });
    web.addJavascriptInterface(new Bridge(), "Native");
    web.loadUrl("https://appassets.androidplatform.net/assets/index.html");
    bound =
        bindService(new Intent(this, InferenceService.class), serviceConnection, BIND_AUTO_CREATE);
  }

  private void event(String type, Object data) {
    try {
      String js =
          "window.receive && window.receive.apply(null,"
              + new JSONArray().put(type).put(data).toString()
              + ")";
      runOnUiThread(
          () -> {
            if (!destroyed && !rendererLost) web.evaluateJavascript(js, null);
          });
    } catch (Exception ignored) {
    }
  }

  private static byte[] read(InputStream in, int limit) throws IOException {
    try (InputStream stream = in;
        ByteArrayOutputStream out = new ByteArrayOutputStream()) {
      byte[] b = new byte[8192];
      int n;
      while ((n = stream.read(b)) != -1) {
        if (out.size() + n > limit) throw new IOException("Archivo demasiado grande");
        out.write(b, 0, n);
      }
      return out.toByteArray();
    }
  }

  private JSONObject model(String id) throws Exception {
    for (int i = 0; i < models.length(); i++)
      if (models.getJSONObject(i).getString("id").equals(id)) return models.getJSONObject(i);
    throw new IOException("Modelo desconocido");
  }

  private File file(JSONObject f) throws Exception {
    return new File(getExternalFilesDir("models"), f.getString("file"));
  }

  private File ready(JSONObject f) throws Exception {
    return new File(file(f).getPath() + ".ready");
  }

  private boolean installed(JSONObject m) throws Exception {
    JSONArray fs = m.getJSONArray("files");
    for (int i = 0; i < fs.length(); i++) {
      JSONObject f = fs.getJSONObject(i);
      if (!ready(f).exists() || file(f).length() != f.getLong("size")) return false;
    }
    return true;
  }

  private void recoverInterruptedLoad() {
    String pending = prefs.getString("pendingLoad", "");
    if (pending.isEmpty()) return;
    try {
      JSONObject attempt = new JSONObject(pending);
      int previousPid = attempt.getInt("pid");
      if (previousPid == android.os.Process.myPid()) return;
      boolean memoryExit = false;
      if (Build.VERSION.SDK_INT >= 30) {
        ActivityManager manager = (ActivityManager) getSystemService(ACTIVITY_SERVICE);
        for (android.app.ApplicationExitInfo info :
            manager.getHistoricalProcessExitReasons(getPackageName(), previousPid, 5)) {
          if (info.getReason() == android.app.ApplicationExitInfo.REASON_LOW_MEMORY)
            memoryExit = true;
        }
      }
      interruptedLoad =
          memoryExit
              ? "Android cerró la carga anterior por memoria baja. Puedes usar Q3 o un"
                  + " contexto menor."
              : "La carga anterior se interrumpió; no hay confirmación de la causa. Puedes usar"
                  + " Q3 o menos contexto.";
    } catch (Exception ignored) {
      interruptedLoad =
          "La carga anterior se interrumpió. Puedes volver a cargar el modelo con menos contexto.";
    }
    prefs.edit().remove("pendingLoad").apply();
  }

  private JSONObject resourceSample() throws Exception {
    return ResourceMonitor.sample(this)
        .put("storage", getExternalFilesDir(null).getUsableSpace() / 1073741824.0)
        .put(
            "systemDark",
            (getResources().getConfiguration().uiMode
                    & android.content.res.Configuration.UI_MODE_NIGHT_MASK)
                == android.content.res.Configuration.UI_MODE_NIGHT_YES);
  }

  private void snapshot() {
    try {
      JSONObject s =
          resourceSample()
              .put("models", models)
              .put("storage", getExternalFilesDir(null).getUsableSpace() / 1073741824.0)
              .put("connected", !token.isEmpty())
              .put("githubLogin", prefs.getString("githubLogin", ""))
              .put("active", active)
              .put("activeContext", activeContext);
      JSONArray ids = new JSONArray();
      for (int i = 0; i < models.length(); i++)
        if (installed(models.getJSONObject(i))) ids.put(models.getJSONObject(i).getString("id"));
      s.put("installed", ids);
      JSONArray usage = new JSONArray();
      for (Map.Entry<String, ?> entry : prefs.getAll().entrySet()) {
        if (entry.getKey().startsWith("usage_")) {
          try {
            usage.put(new JSONObject((String) entry.getValue()));
          } catch (Exception ignored) {
          }
        }
      }
      s.put("usage", usage);
      InferenceService service = inferenceService;
      if (service != null) s.put("inference", service.snapshot());
      event("state", s);
      if (service != null) event("inference", service.snapshot());
    } catch (Exception e) {
      event("error", e.getMessage());
    }
  }

  private void downloads() throws Exception {
    for (int i = 0; i < models.length(); i++) {
      JSONObject m = models.getJSONObject(i);
      JSONArray fs = m.getJSONArray("files");
      for (int j = 0; j < fs.length(); j++) {
        JSONObject f = fs.getJSONObject(j);
        String key = "download_" + f.getString("file");
        long id = prefs.getLong(key, -1);
        if (id == -1) continue;
        try (Cursor c = dm.query(new DownloadManager.Query().setFilterById(id))) {
          if (!c.moveToFirst()) {
            prefs.edit().remove(key).apply();
            continue;
          }
          int status = c.getInt(c.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS));
          long bytes =
              c.getLong(c.getColumnIndexOrThrow(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR));
          event(
              "download",
              new JSONObject()
                  .put("id", m.getString("id"))
                  .put("file", f.getString("file"))
                  .put("bytes", bytes)
                  .put("total", f.getLong("size"))
                  .put("status", status));
          if (status == DownloadManager.STATUS_SUCCESSFUL) {
            event("notice", "Verificando SHA-256: " + m.getString("name"));
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            byte[] buf = new byte[1024 * 1024];
            int n;
            try (InputStream in = new FileInputStream(file(f))) {
              while ((n = in.read(buf)) != -1) digest.update(buf, 0, n);
            }
            StringBuilder hash = new StringBuilder();
            for (byte b : digest.digest()) hash.append(String.format("%02x", b & 255));
            if (!hash.toString().equals(f.getString("sha256"))
                || file(f).length() != f.getLong("size")) {
              dm.remove(id);
              event("error", "Descarga dañada. Vuelve a descargar el modelo.");
            } else {
              try (FileOutputStream marker = new FileOutputStream(ready(f))) {
                marker.write(hash.toString().getBytes(StandardCharsets.UTF_8));
              }
              event("notice", "Archivo verificado: " + m.getString("name"));
            }
            prefs.edit().remove(key).apply();
            snapshot();
          } else if (status == DownloadManager.STATUS_FAILED) {
            dm.remove(id);
            prefs.edit().remove(key).apply();
            event("error", "Falló la descarga. Comprueba la red y el espacio; puedes reintentar.");
            snapshot();
          }
        }
      }
    }
  }

  private void download(String id) throws Exception {
    JSONObject m = model(id);
    long needed = 0;
    JSONArray fs = m.getJSONArray("files");
    for (int i = 0; i < fs.length(); i++)
      if (!ready(fs.getJSONObject(i)).exists()) needed += fs.getJSONObject(i).getLong("size");
    if (getExternalFilesDir(null).getUsableSpace() < needed + 268435456)
      throw new IOException("No hay espacio suficiente para este modelo.");
    for (int i = 0; i < fs.length(); i++) {
      JSONObject f = fs.getJSONObject(i);
      String key = "download_" + f.getString("file");
      if (ready(f).exists() || prefs.contains(key)) continue;
      file(f).delete();
      DownloadManager.Request req =
          new DownloadManager.Request(Uri.parse(f.getString("url")))
              .setTitle("Milo · " + m.getString("name"))
              .setNotificationVisibility(
                  DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
              .setDestinationInExternalFilesDir(this, "models", f.getString("file"));
      prefs.edit().putLong(key, dm.enqueue(req)).apply();
    }
    event("notice", "Descarga iniciada. Android la mantiene aunque salgas de la app.");
  }

  private void cancelDownload(String id) throws Exception {
    JSONArray fs = model(id).getJSONArray("files");
    for (int i = 0; i < fs.length(); i++) {
      JSONObject f = fs.getJSONObject(i);
      String key = "download_" + f.getString("file");
      long task = prefs.getLong(key, -1);
      if (task != -1) dm.remove(task);
      prefs.edit().remove(key).apply();
    }
    event("notice", "Descarga cancelada");
    snapshot();
  }

  private void saveToken(String value) throws Exception {
    if (value.isEmpty()) {
      prefs.edit().remove("token").remove("iv").remove("githubLogin").apply();
      token = "";
      return;
    }
    KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
    ks.load(null);
    if (!ks.containsAlias("github")) {
      KeyGenerator gen = KeyGenerator.getInstance("AES", "AndroidKeyStore");
      gen.init(
          new KeyGenParameterSpec.Builder(
                  "github", KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
              .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
              .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
              .build());
      gen.generateKey();
    }
    Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
    cipher.init(Cipher.ENCRYPT_MODE, ks.getKey("github", null));
    prefs
        .edit()
        .putString(
            "token",
            Base64.encodeToString(
                cipher.doFinal(value.getBytes(StandardCharsets.UTF_8)), Base64.NO_WRAP))
        .putString("iv", Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP))
        .apply();
    token = value;
  }

  private String readToken() throws Exception {
    if (!prefs.contains("token")) return "";
    KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
    ks.load(null);
    Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
    cipher.init(
        Cipher.DECRYPT_MODE,
        ks.getKey("github", null),
        new GCMParameterSpec(128, Base64.decode(prefs.getString("iv", ""), Base64.NO_WRAP)));
    return new String(
        cipher.doFinal(Base64.decode(prefs.getString("token", ""), Base64.NO_WRAP)),
        StandardCharsets.UTF_8);
  }

  /** Transient failure (timeout, 5xx, rate pause): safe to repeat for GET requests. */
  private static final class Transient extends IOException {
    Transient(String message) {
      super(message);
    }
  }

  private void requireNetwork() throws IOException {
    android.net.ConnectivityManager cm =
        (android.net.ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
    android.net.NetworkCapabilities caps =
        cm == null ? null : cm.getNetworkCapabilities(cm.getActiveNetwork());
    if (caps == null || !caps.hasCapability(android.net.NetworkCapabilities.NET_CAPABILITY_INTERNET))
      throw new IOException(
          "Sin conexión a Internet. Conéctate a Wi‑Fi o datos móviles y vuelve a intentarlo.");
  }

  private Object github(String path, String method, JSONObject body, String auth) throws Exception {
    return github(path, method, body, auth, 3 * 1024 * 1024);
  }

  /** GitHub call with a connectivity check, retries with backoff and a response size limit. */
  private Object github(String path, String method, JSONObject body, String auth, int limit)
      throws Exception {
    if (auth.trim().isEmpty())
      throw new IOException("Conecta tu cuenta con un token antes de abrir repositorios.");
    requireNetwork();
    int attempts = method.equals("GET") ? 4 : 1;
    IOException last = null;
    for (int attempt = 0; attempt < attempts; attempt++) {
      if (attempt > 0) Thread.sleep(1500L * attempt);
      try {
        return githubOnce(path, method, body, auth, limit);
      } catch (Transient e) {
        last = e;
        requireNetwork();
      }
    }
    throw last;
  }

  private Object githubOnce(String path, String method, JSONObject body, String auth, int limit)
      throws Exception {
    String target = "https://api.github.com" + path;
    for (int hop = 0; hop < 4; hop++) {
      HttpURLConnection c = (HttpURLConnection) new URL(target).openConnection();
      c.setInstanceFollowRedirects(false);
      c.setConnectTimeout(20000);
      c.setReadTimeout(90000);
      c.setRequestMethod(method);
      c.setRequestProperty("Accept", "application/vnd.github+json");
      c.setRequestProperty("X-GitHub-Api-Version", "2022-11-28");
      c.setRequestProperty("Accept-Encoding", "gzip");
      c.setRequestProperty("Authorization", "Bearer " + auth);
      try {
        if (body != null) {
          c.setDoOutput(true);
          c.setRequestProperty("Content-Type", "application/json");
          try (OutputStream out = c.getOutputStream()) {
            out.write(body.toString().getBytes(StandardCharsets.UTF_8));
          }
        }
        int code = c.getResponseCode();
        if ((code == 301 || code == 302 || code == 307 || code == 308)
            && c.getHeaderField("Location") != null) {
          // Renamed or transferred repositories answer with a redirect on the same API host.
          String next = c.getHeaderField("Location");
          if (!next.startsWith("https://api.github.com/"))
            throw new IOException("GitHub redirigió a un servidor no permitido.");
          target = next;
          continue;
        }
        if (code == 401) {
          if (auth.equals(token)) {
            saveToken("");
            snapshot();
          }
          throw new IOException(
              "GitHub no aceptó el token. Puede estar revocado o caducado; conecta uno válido.");
        }
        if (code == 403 || code == 429) {
          String retry = c.getHeaderField("Retry-After");
          String remaining = c.getHeaderField("X-RateLimit-Remaining");
          String reset = c.getHeaderField("X-RateLimit-Reset");
          if (retry != null && retry.trim().matches("\\d+") && Long.parseLong(retry.trim()) <= 10)
            throw new Transient("GitHub pidió esperar unos segundos.");
          if ("0".equals(remaining) || code == 429 || retry != null) {
            String when = "";
            if (reset != null && reset.trim().matches("\\d+"))
              when =
                  " Vuelve a intentarlo a las "
                      + new java.text.SimpleDateFormat("HH:mm", Locale.getDefault())
                          .format(new Date(Long.parseLong(reset.trim()) * 1000))
                      + ".";
            throw new IOException("Se alcanzó el límite de peticiones de GitHub." + when);
          }
          throw new IOException(
              "GitHub rechazó el acceso. Revisa los repositorios autorizados y el permiso"
                  + " Contents: lectura y escritura.");
        }
        if (code == 404)
          throw new IOException(
              "GitHub no encontró eso. Revisa el repositorio, la rama, la ruta y que el token tenga"
                  + " acceso.");
        if (code >= 500) throw new Transient("GitHub no responde (HTTP " + code + ").");
        if (code < 200 || code >= 300)
          throw new IOException(
              code == 409 || code == 422
                  ? "GitHub rechazó la operación: el archivo cambió (recárgalo), la rama ya existe o"
                      + " ya hay un pull request igual."
                  : "GitHub HTTP " + code + ". Revisa token, permisos y repositorio.");
        if (code == 204) return new JSONObject();
        InputStream in = c.getInputStream();
        if ("gzip".equalsIgnoreCase(c.getContentEncoding()))
          in = new java.util.zip.GZIPInputStream(in);
        return new JSONTokener(new String(read(in, limit), StandardCharsets.UTF_8)).nextValue();
      } catch (java.net.SocketTimeoutException
          | java.net.UnknownHostException
          | java.net.ConnectException
          | javax.net.ssl.SSLException
          | java.io.EOFException e) {
        throw new Transient(
            "No hay respuesta de GitHub. Revisa tu conexión a Internet e inténtalo otra vez.");
      } finally {
        c.disconnect();
      }
    }
    throw new IOException("GitHub redirigió demasiadas veces.");
  }

  /** Lists a directory through the Git Trees API, which is not capped at 1,000 entries. */
  private JSONArray bigDirectory(String repo, String branch, String dir) throws Exception {
    String ref = dir.isEmpty() ? branch : branch + ":" + dir;
    JSONObject tree =
        (JSONObject)
            github("/repos/" + repo + "/git/trees/" + enc(ref), "GET", null, token, 24 * 1024 * 1024);
    JSONArray entries = tree.getJSONArray("tree"), out = new JSONArray();
    for (int i = 0; i < entries.length() && i < 3000; i++) {
      JSONObject e = entries.getJSONObject(i);
      String name = e.getString("path");
      out.put(
          new JSONObject()
              .put("name", name)
              .put("path", dir.isEmpty() ? name : dir + "/" + name)
              .put("type", e.getString("type").equals("tree") ? "dir" : "file")
              .put("size", e.optLong("size")));
    }
    if (entries.length() > 3000)
      out.put(
          new JSONObject()
              .put("name", "… y " + (entries.length() - 3000) + " elementos más. Usa Buscar.")
              .put("type", "note"));
    return out;
  }

  private static String enc(String s) throws Exception {
    return java.net.URLEncoder.encode(s, "UTF-8").replace("+", "%20");
  }

  private static String repo(String s) throws Exception {
    if (!s.matches("[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+"))
      throw new IOException("Usa propietario/repositorio");
    return s;
  }

  private static String path(String s) throws Exception {
    StringBuilder b = new StringBuilder();
    for (String segment : s.split("/")) {
      if (segment.equals("..")) throw new IOException("Ruta inválida");
      if (b.length() > 0) b.append('/');
      b.append(enc(segment));
    }
    return b.toString();
  }

  private android.speech.tts.TextToSpeech speech;
  private boolean speechReady;
  private String pendingSpeech;
  private float speechRate = 1;

  private void readAloud() {
    if (!speechReady || pendingSpeech == null) return;
    String text = pendingSpeech;
    pendingSpeech = null;
    speech.setSpeechRate(speechRate);
    int limit = android.speech.tts.TextToSpeech.getMaxSpeechInputLength();
    for (int start = 0; start < text.length();) {
      int end = Math.min(text.length(), start + limit);
      if (end < text.length()) {
        int split = text.lastIndexOf(' ', end);
        if (split > start) end = split + 1;
        else if (Character.isHighSurrogate(text.charAt(end - 1))) end--;
      }
      int queue = start == 0 ? android.speech.tts.TextToSpeech.QUEUE_FLUSH
          : android.speech.tts.TextToSpeech.QUEUE_ADD;
      speech.speak(text.substring(start, end), queue, null, "milo-response-" + start);
      start = end;
    }
  }

  private void speakText(String text, double rate) {
    pendingSpeech = text;
    speechRate = (float) Math.max(.5, Math.min(2, rate));
    if (speech != null) {
      readAloud();
      return;
    }
    speech = new android.speech.tts.TextToSpeech(this, status -> handler.post(() -> {
      if (destroyed || speech == null) return;
      speechReady = status == android.speech.tts.TextToSpeech.SUCCESS;
      if (speechReady) {
        speech.setLanguage(java.util.Locale.getDefault());
        readAloud();
      } else {
        event("error", "El dispositivo no tiene una voz de lectura disponible.");
        speech.shutdown();
        speech = null;
      }
    }));
  }

  public class Bridge {
    @JavascriptInterface
    public void command(String action, String payload) {
      if (action.equals("tokenHelp")) {
        runOnUiThread(
            () -> {
              try {
                startActivity(
                    new Intent(
                        Intent.ACTION_VIEW,
                        Uri.parse("https://github.com/settings/personal-access-tokens/new")));
              } catch (Exception e) {
                event("error", "Abre github.com/settings/personal-access-tokens en tu navegador.");
              }
            });
        return;
      }
      if (action.equals("serverModels")) {
        io.execute(() -> {
          try {
            event("serverModels", new LlamaServer().models(new JSONObject(payload).getString("url")));
          } catch (Exception ex) {
            event("serverError","No se pudo conectar. "+ex.getMessage());
          }
        });
        return;
      }
      if (action.equals("stop")) {
        if (inferenceService != null) inferenceService.stopGeneration();
        return;
      }
      if (action.equals("attachFile")) {
        runOnUiThread(
            () -> {
              try {
                JSONObject p = new JSONObject(payload);
                pickerSessionId = p.optString("sessionId");
                pickerPurpose = p.optString("purpose");
                pickerLimit = Math.max(1000, Math.min(4000000, p.optInt("limit", 16000)));
              } catch (JSONException e) {
                pickerSessionId = "";
                pickerPurpose = "";
                pickerLimit = 16000;
              }
              Intent intent =
                  new Intent(Intent.ACTION_OPEN_DOCUMENT)
                      .setType("*/*")
                      .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                      .addCategory(Intent.CATEGORY_OPENABLE);
              startActivityForResult(intent, 13);
            });
        return;
      }
      if (action.equals("folderPick")) {
        runOnUiThread(
            () -> {
              Intent intent =
                  new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)
                      .addFlags(
                          Intent.FLAG_GRANT_READ_URI_PERMISSION
                              | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                              | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
                              | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION);
              startActivityForResult(intent, 14);
            });
        return;
      }
      if (action.equals("folderClear")) {
        String old = getSharedPreferences("folder", MODE_PRIVATE).getString("uri", "");
        getSharedPreferences("folder", MODE_PRIVATE).edit().clear().apply();
        if (!old.isEmpty()) {
          try {
            getContentResolver()
                .releasePersistableUriPermission(
                    Uri.parse(old),
                    Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
          } catch (Exception ignored) {
          }
        }
        folderEvent();
        return;
      }
      if (action.equals("folderStatus")) {
        folderEvent();
        return;
      }
      if (action.equals("fs")) {
        io.execute(
            () -> {
              JSONObject result = new JSONObject();
              try {
                JSONObject req = new JSONObject(payload);
                String uri = getSharedPreferences("folder", MODE_PRIVATE).getString("uri", "");
                if (uri.isEmpty()) {
                  result.put("ok", false).put("error", "No hay carpeta compartida.");
                } else {
                  result = new FolderAccess(getContentResolver(), Uri.parse(uri)).run(req);
                }
                result.put("id", req.optString("id"));
              } catch (Exception e) {
                try {
                  result.put("ok", false).put("error", String.valueOf(e.getMessage()));
                } catch (JSONException ignored) {
                }
              }
              event("fsresult", result);
            });
        return;
      }
      if (action.equals("saveImage")) {
        try {
          String name = new File(new JSONObject(payload).optString("name")).getName();
          if (!name.matches("[0-9a-f]{32}\\.png")) return;
          pendingImage = new File(new File(getFilesDir(), "gen"), name);
          runOnUiThread(
              () ->
                  startActivityForResult(
                      new Intent(Intent.ACTION_CREATE_DOCUMENT)
                          .setType("image/png")
                          .addCategory(Intent.CATEGORY_OPENABLE)
                          .putExtra(Intent.EXTRA_TITLE, "auren-" + name.substring(0, 8) + ".png"),
                      15));
        } catch (JSONException ignored) {
        }
        return;
      }
      if (action.equals("openLink")) {
        try {
          String url = new JSONObject(payload).optString("url");
          if (url.startsWith("https://") || url.startsWith("http://"))
            runOnUiThread(
                () -> {
                  try {
                    startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
                  } catch (Exception e) {
                    event("error", "No hay una app para abrir el enlace.");
                  }
                });
        } catch (JSONException ignored) {
        }
        return;
      }
      if (action.equals("image")) {
        runOnUiThread(
            () -> {
              if (busy) {
                event("error", "Espera a que termine la respuesta.");
                return;
              }
              try {
                pickerSessionId = new JSONObject(payload).optString("sessionId");
              } catch (JSONException e) {
                event("error", "No se pudo identificar el chat.");
                return;
              }
              Intent intent =
                  new Intent(Intent.ACTION_OPEN_DOCUMENT)
                      .setType("image/*")
                      .addCategory(Intent.CATEGORY_OPENABLE);
              startActivityForResult(intent, 11);
            });
        return;
      }
      if (action.equals("export")) {
        runOnUiThread(
            () -> {
              try {
                JSONObject request = new JSONObject(payload);
                String format = request.getString("format");
                String content = request.getString("content");
                if (content.trim().isEmpty())
                  throw new IllegalArgumentException("La respuesta está vacía.");
                exportContent = content;
                exportFormat = format;
                startActivityForResult(
                    new Intent(Intent.ACTION_CREATE_DOCUMENT)
                        .setType(
                            format.equals("raw")
                                ? Exporter.safeMime(request.optString("mime"))
                                : Exporter.mime(format))
                        .addCategory(Intent.CATEGORY_OPENABLE)
                        .putExtra(
                            Intent.EXTRA_TITLE,
                            format.equals("raw")
                                ? Exporter.fileName(request.optString("title"))
                                : Exporter.safeName(request.optString("title"), format)),
                    12);
              } catch (Exception e) {
                event("error", "No se pudo preparar el archivo: " + e.getMessage());
              }
            });
        return;
      }
      if (action.equals("forgetChat")) {
        String session;
        try {
          session = new JSONObject(payload).getString("sessionId");
        } catch (JSONException invalid) {
          return;
        }
        runOnUiThread(() -> {
          if (inferenceService != null && !session.isEmpty()) inferenceService.forgetChat(session);
        });
        return;
      }
      if (action.equals("clearImage") || action.equals("clearImages")) {
        runOnUiThread(
            () -> {
              if (inferenceService != null) {
                inferenceService.clearImage();
                if (action.equals("clearImages")) inferenceService.clearImages();
              }
            });
        return;
      }
      if (action.equals("shareText")) {
        runOnUiThread(() -> {
          try {
            String text = new JSONObject(payload).getString("text");
            Intent share = new Intent(Intent.ACTION_SEND).setType("text/plain")
                .putExtra(Intent.EXTRA_TEXT, text);
            startActivity(Intent.createChooser(share, "Compartir respuesta"));
          } catch (JSONException | RuntimeException error) {
            event("notice", "No se pudo compartir la respuesta. Prueba a copiar el texto.");
          }
        });
        return;
      }
      if (action.equals("speakText")) {
        try {
          JSONObject args = new JSONObject(payload);
          runOnUiThread(() -> speakText(args.optString("text"), args.optDouble("rate", 1)));
        } catch (JSONException ignored) {}
        return;
      }
      if (action.equals("stopSpeaking")) {
        runOnUiThread(() -> {
          pendingSpeech = null;
          if (speech != null) speech.stop();
        });
        return;
      }
      if (action.equals("notificationSettings")) {
        runOnUiThread(() -> startActivity(
            new Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                .putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, getPackageName())));
        return;
      }
      if (action.equals("backgroundSettings")) {
        runOnUiThread(
            () ->
                startActivity(
                    new Intent(
                        android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                        android.net.Uri.parse("package:" + getPackageName()))));
        return;
      }
      if (action.equals("inferenceState")) {
        runOnUiThread(
            () -> {
              if (inferenceService != null) event("inference", inferenceService.snapshot());
            });
        return;
      }
      if (action.equals("unload")) {
        runOnUiThread(
            () -> {
              if (inferenceService != null) inferenceService.releaseModel();
            });
        return;
      }
      if (action.equals("chat")
          || action.equals("load")
          || action.equals("delete")
          || action.equals("imagine")) {
        runOnUiThread(
            () -> {
              try {
                JSONObject request = new JSONObject(payload);
                if (action.equals("chat"))
                  request =
                      ChatContext.prepare(
                          request, !token.isEmpty(), prefs.getString("githubLogin", ""));
                InferenceService.enqueue(MainActivity.this, action, request, null, 0, 0);
                if (Build.VERSION.SDK_INT >= 33
                    && checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)
                        != android.content.pm.PackageManager.PERMISSION_GRANTED
                    && !prefs.getBoolean("notificationAsked", false)) {
                  prefs.edit().putBoolean("notificationAsked", true).apply();
                  requestPermissions(
                      new String[] {android.Manifest.permission.POST_NOTIFICATIONS}, 12);
                }
              } catch (Exception e) {
                try {
                  event(
                      "operationError",
                      new JSONObject()
                          .put("action", action)
                          .put(
                              "message",
                              e.getMessage() == null
                                  ? "No se pudo iniciar el servicio local"
                                  : e.getMessage()));
                } catch (JSONException ignored) {
                }
                event("done", false);
              }
            });
        return;
      }
      io.execute(
          () -> {
            try {
              JSONObject p = new JSONObject(payload);
              switch (action) {
                case "gitDesk": {
                  String auth=token;
                  GitDesk desk = new GitDesk((endpoint,method,body) -> github(endpoint,method,body,auth,16*1024*1024));
                  event("gitDesk",desk.execute(p).put("requestId",p.getString("requestId")));
                  break;
                }
                case "appearance":
                  boolean light = p.optBoolean("light", false);
                  runOnUiThread(
                      () -> {
                        if (destroyed) return;
                        int background = light ? Color.rgb(246, 243, 237) : Color.rgb(25, 24, 23);
                        web.setBackgroundColor(background);
                        ((android.view.View) web.getParent()).setBackgroundColor(background);
                        getWindow().setStatusBarColor(background);
                        getWindow().setNavigationBarColor(background);
                        androidx.core.view.WindowInsetsControllerCompat controller =
                            androidx.core.view.WindowCompat.getInsetsController(getWindow(), web);
                        controller.setAppearanceLightStatusBars(light);
                        controller.setAppearanceLightNavigationBars(light);
                      });
                  break;
                case "state":
                  snapshot();
                  break;
                case "download":
                  download(p.getString("id"));
                  break;
                case "cancel":
                  cancelDownload(p.getString("id"));
                  break;
                case "connect":
                  {
                    String t = p.getString("token").trim();
                    JSONObject user = (JSONObject) github("/user", "GET", null, t);
                    saveToken(t);
                    prefs.edit().putString("githubLogin", user.getString("login")).apply();
                    event("notice", "Conectado como " + user.getString("login"));
                    snapshot();
                    break;
                  }
                case "disconnect":
                  saveToken("");
                  snapshot();
                  event("notice", "Token eliminado");
                  break;
                case "repos":
                  {
                    JSONArray all = new JSONArray();
                    for (int page = 1; page <= 10; page++) {
                      JSONArray part =
                          (JSONArray)
                              github(
                                  "/user/repos?per_page=100&sort=updated&page="
                                      + page
                                      + "&affiliation=owner,collaborator,organization_member",
                                  "GET",
                                  null,
                                  token);
                      for (int i = 0; i < part.length(); i++) {
                        JSONObject r = part.getJSONObject(i);
                        all.put(
                            new JSONObject()
                                .put("full_name", r.getString("full_name"))
                                .put("default_branch", r.optString("default_branch", "main"))
                                .put("private", r.optBoolean("private")));
                      }
                      if (part.length() < 100) break;
                    }
                    event("repos", all);
                    break;
                  }
                case "read":
                  {
                    String r = repo(p.getString("repo")), f = path(p.optString("path"));
                    Object result =
                        github(
                            "/repos/" + r + "/contents/" + f + "?ref=" + enc(p.getString("branch")),
                            "GET",
                            null,
                            token);
                    if (result instanceof JSONObject) {
                      JSONObject ob = (JSONObject) result;
                      if (ob.optLong("size") > 524288 || !ob.optString("encoding").equals("base64"))
                        throw new IOException(
                            "Solo se pueden editar archivos de texto de hasta 512 KB.");
                      String text =
                          StandardCharsets.UTF_8
                              .newDecoder()
                              .onMalformedInput(java.nio.charset.CodingErrorAction.REPORT)
                              .onUnmappableCharacter(java.nio.charset.CodingErrorAction.REPORT)
                              .decode(
                                  java.nio.ByteBuffer.wrap(
                                      Base64.decode(ob.getString("content"), Base64.DEFAULT)))
                              .toString();
                      if (text.indexOf('\0') >= 0)
                        throw new IOException("No se pueden editar archivos binarios.");
                      ob.put("text", text);
                    }
                    if (result instanceof JSONArray && ((JSONArray) result).length() >= 1000) {
                      try {
                        result = bigDirectory(r, p.getString("branch"), p.optString("path"));
                      } catch (IOException ignored) {
                        // Keep the truncated listing rather than failing the whole request.
                      }
                    }
                    event(
                        "file",
                        new JSONObject()
                            .put("repo", r)
                            .put("path", p.optString("path"))
                            .put("branch", p.getString("branch"))
                            .put("result", result));
                    break;
                  }
                case "find":
                  {
                    String r = repo(p.getString("repo")), q = p.getString("query").trim();
                    if (q.length() < 2) throw new IOException("Escribe al menos 2 letras.");
                    JSONObject t;
                    try {
                      t =
                          (JSONObject)
                              github(
                                  "/repos/" + r + "/git/trees/" + enc(p.getString("branch")) + "?recursive=1",
                                  "GET",
                                  null,
                                  token,
                                  24 * 1024 * 1024);
                    } catch (IOException e) {
                      if ("Archivo demasiado grande".equals(e.getMessage()))
                        throw new IOException(
                            "El repositorio es demasiado grande para buscar por nombre. Usa Buscar"
                                + " en el código o abre carpetas.");
                      throw e;
                    }
                    String lower = q.toLowerCase(Locale.ROOT);
                    JSONArray tree = t.getJSONArray("tree"), out = new JSONArray();
                    for (int i = 0; i < tree.length() && out.length() < 200; i++) {
                      JSONObject e = tree.getJSONObject(i);
                      if (e.optString("type").equals("blob")
                          && e.getString("path").toLowerCase(Locale.ROOT).contains(lower))
                        out.put(
                            new JSONObject()
                                .put("path", e.getString("path"))
                                .put("size", e.optLong("size")));
                    }
                    event(
                        "found",
                        new JSONObject()
                            .put("repo", r)
                            .put("query", q)
                            .put("mode", "name")
                            .put("results", out)
                            .put("truncated", t.optBoolean("truncated")));
                    break;
                  }
                case "search":
                  {
                    String r = repo(p.getString("repo")), q = p.getString("query").trim();
                    if (q.length() < 2) throw new IOException("Escribe al menos 2 letras.");
                    JSONObject t =
                        (JSONObject)
                            github(
                                "/search/code?per_page=40&q=" + enc(q) + "+repo:" + r,
                                "GET",
                                null,
                                token);
                    JSONArray items = t.getJSONArray("items"), out = new JSONArray();
                    for (int i = 0; i < items.length(); i++)
                      out.put(new JSONObject().put("path", items.getJSONObject(i).getString("path")));
                    event(
                        "found",
                        new JSONObject()
                            .put("repo", r)
                            .put("query", q)
                            .put("mode", "code")
                            .put("results", out)
                            .put("truncated", t.optBoolean("incomplete_results")));
                    break;
                  }
                case "write":
                  {
                    if (p.getString("message").trim().isEmpty())
                      throw new IOException("Escribe un mensaje de commit");
                    String r = repo(p.getString("repo"));
                    JSONObject body =
                        new JSONObject()
                            .put("message", p.getString("message"))
                            .put("branch", p.getString("branch"))
                            .put(
                                "content",
                                Base64.encodeToString(
                                    p.getString("text").getBytes(StandardCharsets.UTF_8),
                                    Base64.NO_WRAP));
                    if (!p.optString("sha").isEmpty()) body.put("sha", p.getString("sha"));
                    JSONObject result =
                        (JSONObject)
                            github(
                                "/repos/" + r + "/contents/" + path(p.getString("path")),
                                "PUT",
                                body,
                                token);
                    event(
                        "saved",
                        new JSONObject()
                            .put("repo", r)
                            .put("path", p.getString("path"))
                            .put("branch", p.getString("branch"))
                            .put("sha", result.getJSONObject("content").getString("sha"))
                            .put(
                                "url",
                                result.getJSONObject("commit").optString("html_url", "")));
                    break;
                  }
                case "branch":
                  {
                    String r = repo(p.getString("repo")), name = p.getString("name").trim();
                    if (!name.matches("[A-Za-z0-9._/-]{1,100}") || name.contains(".."))
                      throw new IOException("Nombre de rama no válido");
                    JSONObject base =
                        (JSONObject)
                            github(
                                "/repos/" + r + "/git/ref/heads/" + path(p.getString("from")),
                                "GET",
                                null,
                                token);
                    github(
                        "/repos/" + r + "/git/refs",
                        "POST",
                        new JSONObject()
                            .put("ref", "refs/heads/" + name)
                            .put("sha", base.getJSONObject("object").getString("sha")),
                        token);
                    event(
                        "ghbranch",
                        new JSONObject()
                            .put("repo", r)
                            .put("name", name)
                            .put("from", p.getString("from")));
                    break;
                  }
                case "pr":
                  {
                    String r = repo(p.getString("repo"));
                    JSONObject res =
                        (JSONObject)
                            github(
                                "/repos/" + r + "/pulls",
                                "POST",
                                new JSONObject()
                                    .put("title", p.getString("title"))
                                    .put("head", p.getString("head"))
                                    .put("base", p.getString("base"))
                                    .put("body", p.optString("body")),
                                token);
                    event(
                        "ghpr",
                        new JSONObject()
                            .put("repo", r)
                            .put("number", res.getInt("number"))
                            .put("url", res.optString("html_url")));
                    break;
                  }
              }
            } catch (Exception e) {
              if (action.equals("gitDesk")) {
                try {
                  event("gitDesk",new JSONObject().put("requestId",new JSONObject(payload).optString("requestId"))
                      .put("error",e.getMessage()==null?"No se pudo completar la acción de GitHub.":e.getMessage()));
                } catch (JSONException ignored) {}
              } else if (action.equals("connect")
                  || action.equals("disconnect")
                  || action.equals("repos")
                  || action.equals("read")
                  || action.equals("find")
                  || action.equals("search")
                  || action.equals("branch")
                  || action.equals("pr")
                  || action.equals("write")) {
                try {
                  event(
                      "githubError",
                      new JSONObject().put("action", action).put("message", e.getMessage()));
                } catch (JSONException ignored) {
                }
              } else event("error", e.getMessage());
            }
          });
    }
  }

  @Override
  protected void onActivityResult(int request, int result, Intent data) {
    super.onActivityResult(request, result, data);
    if (request == 15) {
      File source = pendingImage;
      if (result != RESULT_OK || data == null || data.getData() == null || source == null || !source.isFile()) return;
      Uri target = data.getData();
      io.execute(
          () -> {
            try (java.io.InputStream in = new java.io.FileInputStream(source);
                java.io.OutputStream out = getContentResolver().openOutputStream(target, "wt")) {
              byte[] buf = new byte[16384];
              int n;
              while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
              event("notice", "Imagen guardada.");
            } catch (Exception e) {
              event("error", "No se pudo guardar la imagen: " + e.getMessage());
            }
          });
      return;
    }
    if (request == 13) {
      if (result != RESULT_OK || data == null) return;
      java.util.List<Uri> uris = new java.util.ArrayList<>();
      if (data.getClipData() != null)
        for (int i = 0; i < (pickerPurpose.equals("push") ? data.getClipData().getItemCount() : Math.min(5, data.getClipData().getItemCount())); i++)
          uris.add(data.getClipData().getItemAt(i).getUri());
      else if (data.getData() != null) uris.add(data.getData());
      String session = pickerSessionId, purpose = pickerPurpose;
      int limit = pickerLimit;
      io.execute(
          () -> {
            for (Uri u : uris) event("attachment", readAttachment(u, session, purpose, limit));
          });
      return;
    }
    if (request == 14) {
      if (result != RESULT_OK || data == null || data.getData() == null) return;
      Uri tree = data.getData();
      try {
        getContentResolver()
            .takePersistableUriPermission(
                tree, Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        getSharedPreferences("folder", MODE_PRIVATE).edit().putString("uri", tree.toString()).apply();
      } catch (Exception e) {
        event("error", "No se pudo guardar el permiso de la carpeta: " + e.getMessage());
      }
      folderEvent();
      return;
    }
    if (request == 12) {
      String content = exportContent, format = exportFormat;
      exportContent = null;
      exportFormat = "";
      if (result != RESULT_OK || data == null || data.getData() == null || content == null) return;
      Uri target = data.getData();
      new Thread(
              () -> {
                try (OutputStream out = getContentResolver().openOutputStream(target, "wt")) {
                  if (out == null) throw new IOException("No se pudo abrir el destino.");
                  out.write(Exporter.export(content, format));
                  event("notice", "Archivo guardado.");
                } catch (Exception e) {
                  event("error", "No se pudo guardar el archivo: " + e.getMessage());
                }
              },
              "export")
          .start();
      return;
    }
    if (request != 11) return;
    if (result != RESULT_OK || data == null) {
      if (inferenceService != null)
        event("image", inferenceService.snapshot().optJSONObject("selectedImage"));
      return;
    }
    Uri uri = data.getData();
    if (uri == null) {
      event("error", "No se recibió la imagen seleccionada.");
      return;
    }
    try {
      event("image", new JSONObject().put("status", "loading").put("sessionId", pickerSessionId));
      try {
        getContentResolver()
            .takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
      } catch (SecurityException ignored) {
      }
      JSONObject requestData =
          new JSONObject().put("uri", uri.toString()).put("sessionId", pickerSessionId);
      InferenceService.enqueue(this, "prepareImage", requestData, null, 0, 0);
    } catch (Exception e) {
      try {
        event(
            "image",
            new JSONObject()
                .put("status", "error")
                .put("sessionId", pickerSessionId)
                .put("error", "No se pudo adjuntar la imagen: " + e.getMessage()));
      } catch (Exception ignored) {
      }
      event("error", "No se pudo adjuntar la imagen: " + e.getMessage());
    }
  }

  private void folderEvent() {
    String uri = getSharedPreferences("folder", MODE_PRIVATE).getString("uri", "");
    JSONObject o = new JSONObject();
    try {
      if (!uri.isEmpty()) {
        boolean granted = false;
        for (android.content.UriPermission p : getContentResolver().getPersistedUriPermissions())
          if (p.getUri().toString().equals(uri) && p.isWritePermission()) granted = true;
        if (granted)
          o.put("name", new FolderAccess(getContentResolver(), Uri.parse(uri)).rootName());
      }
    } catch (Exception ignored) {
    }
    event("folder", o);
  }

  private JSONObject officeParts(InputStream input) throws Exception {
    JSONObject parts = new JSONObject();
    int remaining = 4 * 1024 * 1024, count = 0, budget = 32 * 1024 * 1024;
    try (java.util.zip.ZipInputStream zip = new java.util.zip.ZipInputStream(input)) {
      java.util.zip.ZipEntry entry;
      byte[] buf = new byte[8192];
      while ((entry = zip.getNextEntry()) != null) {
        if (++count > 2048) throw new IOException("Demasiadas partes en el documento.");
        String key = entry.getName();
        if (key.matches("(word/document|xl/sharedStrings|xl/worksheets/sheet[0-9]+|ppt/slides/slide[0-9]+)\\.xml")) {
          SafeText.Chunk xml = SafeText.readLimited(zip, remaining);
          if (xml.truncated) throw new IOException("El contenido XML supera 4 MiB.");
          remaining -= xml.data.length;
          parts.put(key, new String(xml.data, StandardCharsets.UTF_8));
        } else {
          int n;
          while ((n = zip.read(buf)) > 0)
            if ((budget -= n) < 0) throw new IOException("El documento contiene demasiados datos.");
        }
      }
    }
    if (parts.length() == 0) throw new IOException("Archivo de Office no reconocido.");
    return parts;
  }

  private JSONObject readAttachment(Uri uri, String session, String purpose, int limit) {
    JSONObject o = new JSONObject();
    try {
      String name = "archivo";
      try (android.database.Cursor c =
          getContentResolver().query(uri, new String[] {android.provider.OpenableColumns.DISPLAY_NAME}, null, null, null)) {
        if (c != null && c.moveToFirst() && c.getString(0) != null) name = c.getString(0);
      }
      o.put("name", name).put("sessionId", session).put("purpose", purpose);
      String lower = name.toLowerCase(Locale.ROOT);
      boolean office = lower.matches(".*\\.(docx|xlsx|pptx)");
      boolean pdf = lower.endsWith(".pdf");
      if ((office || pdf) && !purpose.isEmpty())
        throw new IOException("Selecciona un archivo de texto para esta operación.");
      if (lower.matches(".*\\.(doc|xls|ppt)"))
        throw new IOException("Usa el formato moderno .docx, .xlsx o .pptx.");
      try (InputStream in = getContentResolver().openInputStream(uri)) {
        if (in == null) throw new IOException("No se pudo abrir el archivo.");
        if (office) return o.put("parts", officeParts(in)).put("status", "ok");
        int max = pdf || purpose.equals("import") ? 8 * 1024 * 1024 : SafeText.MAX_READ_BYTES;
        SafeText.Chunk chunk = SafeText.readLimited(in, max);
        String text;
        if (pdf) {
          if (chunk.truncated) throw new IOException("El PDF supera los 8 MiB.");
          com.tom_roush.pdfbox.android.PDFBoxResourceLoader.init(getApplicationContext());
          try (com.tom_roush.pdfbox.pdmodel.PDDocument doc =
              com.tom_roush.pdfbox.pdmodel.PDDocument.load(chunk.data)) {
            if (!doc.getCurrentAccessPermission().canExtractContent())
              throw new IOException("El documento no permite extraer texto.");
            com.tom_roush.pdfbox.text.PDFTextStripper reader = new com.tom_roush.pdfbox.text.PDFTextStripper();
            StringBuilder out = new StringBuilder();
            for (int page = 1; page <= doc.getNumberOfPages() && out.length() <= limit; page++) {
              reader.setStartPage(page);
              reader.setEndPage(page);
              out.append(reader.getText(doc));
            }
            text = out.toString();
            if (text.trim().isEmpty()) throw new IOException("PDF sin texto. Adjunta una captura con un modelo de visión.");
          }
        } else text = SafeText.decode(chunk.data);
        if (text == null)
          return o.put("status", "error").put("error", name + ": no es un archivo de texto.");
        boolean cut = chunk.truncated;
        if (text.length() > limit) {
          text = text.substring(0, limit);
          cut = true;
        }
        o.put("status", "ok").put("text", text).put("truncated", cut);
      }
    } catch (Exception e) {
      try {
        o.put("status", "error").put("error", "No se pudo leer el archivo: " + e.getMessage());
      } catch (JSONException ignored) {
      }
    }
    return o;
  }

  @Override
  protected void onSaveInstanceState(Bundle out) {
    out.putString("pickerSessionId", pickerSessionId);
    out.putString("pickerPurpose",pickerPurpose);
    out.putInt("pickerLimit",pickerLimit);
    out.putString("exportContent", exportContent);
    out.putString("exportFormat", exportFormat);
    super.onSaveInstanceState(out);
  }

  @Override
  public void onConfigurationChanged(android.content.res.Configuration configuration) {
    super.onConfigurationChanged(configuration);
    event(
        "systemTheme",
        (configuration.uiMode & android.content.res.Configuration.UI_MODE_NIGHT_MASK)
            == android.content.res.Configuration.UI_MODE_NIGHT_YES);
  }

  @Override
  public void onBackPressed() {
    if (destroyed) return;
    if (rendererLost) {
      recoverWebView();
      return;
    }
    web.evaluateJavascript(
        "typeof window.handleBack === 'function' && window.handleBack()",
        handled -> {
          if (destroyed || "true".equals(handled)) return;
          new AlertDialog.Builder(this)
              .setMessage("¿Salir de Milo?")
              .setPositiveButton("Salir", (d, w) -> finish())
              .setNegativeButton("Continuar", null)
              .show();
        });
  }

  /** Rebuilds the UI after the WebView renderer was killed; the model and any job keep running. */
  private void recoverWebView() {
    if (destroyed || !rendererLost || rendererRecovering) return;
    rendererRecovering = true;
    long now = SystemClock.elapsedRealtime();
    boolean looping = lastRendererRecovery >= 0 && now - lastRendererRecovery < 10000;
    lastRendererRecovery = now;
    // A second loss right after recovering means recreating will not help: leave the
    // service running and let the next launch start from a clean WebView.
    if (looping) finish();
    else recreate();
  }

  @Override
  protected void onResume() {
    super.onResume();
    if (!rendererLost) web.onResume();
    if (inferenceService != null) event("inference", inferenceService.snapshot());
  }

  @Override
  protected void onPause() {
    if (!rendererLost) web.onPause();
    super.onPause();
  }

  @Override
  protected void onStart() {
    super.onStart();
    visible = true;
    if (rendererLost) handler.post(this::recoverWebView);
    handler.post(ticker);
    if (inferenceService != null) inferenceService.listen(inferenceListener);
  }

  @Override
  protected void onStop() {
    visible = false;
    handler.removeCallbacks(ticker);
    if (inferenceService != null) inferenceService.unlisten(inferenceListener);
    super.onStop();
  }

  @Override
  protected void onDestroy() {
    destroyed = true;
    if (speech != null) speech.shutdown();
    handler.removeCallbacks(ticker);
    if (inferenceService != null) inferenceService.unlisten(inferenceListener);
    if (bound) {
      unbindService(serviceConnection);
      bound = false;
    }
    inferenceService = null;
    io.shutdown();
    if (web.getParent() instanceof android.view.ViewGroup)
      ((android.view.ViewGroup) web.getParent()).removeView(web);
    web.destroy();
    super.onDestroy();
  }
}
