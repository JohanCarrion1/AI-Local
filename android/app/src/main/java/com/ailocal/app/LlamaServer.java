package com.ailocal.app;

import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;
import org.json.*;

/** OpenAI-compatible llama-server client. No GitHub headers, cookies or redirects. */
final class LlamaServer {
  private volatile HttpURLConnection pending;

  static String base(String input) throws Exception {
    URI uri = new URI(input.trim());
    String host = uri.getHost();
    if (host == null || uri.getRawUserInfo()!=null || uri.getRawQuery()!=null ||
        uri.getRawFragment()!=null || uri.getPort()>65535 || uri.getPort()==0)
      throw new IOException("Introduce la URL base sin credenciales ni parámetros.");
    boolean local = host.equalsIgnoreCase("localhost") || host.equals("127.0.0.1") || host.equals("10.0.2.2");
    if (!"https".equalsIgnoreCase(uri.getScheme()) && !(local && "http".equalsIgnoreCase(uri.getScheme())))
      throw new IOException("Fuera de localhost debes utilizar HTTPS.");
    String url = uri.toASCIIString().replaceAll("/+$","").replaceFirst("/(chat/completions|models)$","");
    return url.endsWith("/v1") ? url : url + "/v1";
  }

  private HttpURLConnection open(String url, String path) throws Exception {
    HttpURLConnection c = (HttpURLConnection)new URL(base(url)+path).openConnection();
    c.setConnectTimeout(8000);
    c.setReadTimeout(path.equals("/models") ? 15000 : 180000);
    c.setInstanceFollowRedirects(false);
    c.setUseCaches(false);
    return c;
  }

  private BufferedReader response(HttpURLConnection c) throws Exception {
    int status=c.getResponseCode();
    if (status!=200) throw new IOException("Servidor de IA: HTTP "+status+". Revisa la URL y el modelo.");
    return new BufferedReader(new InputStreamReader(c.getInputStream(), StandardCharsets.UTF_8));
  }

  private JSONObject json(BufferedReader reader) throws Exception {
    StringBuilder data = new StringBuilder();
    char[] buf = new char[4096];
    int n;
    while ((n=reader.read(buf))!=-1) {
      if (data.length()+n>4194304) throw new IOException("Respuesta del servidor demasiado grande.");
      data.append(buf,0,n);
    }
    return new JSONObject(data.toString());
  }

  JSONObject models(String url) throws Exception {
    HttpURLConnection c=open(url,"/models");
    try (BufferedReader reader=response(c)) {
      JSONArray items=json(reader).getJSONArray("data"), ids=new JSONArray();
      for(int i=0;i<items.length();i++) {
        String id=items.getJSONObject(i).optString("id").trim();
        if(!id.isEmpty()) ids.put(id);
      }
      if(ids.length()==0) throw new IOException("El servidor no tiene modelos cargados.");
      return new JSONObject().put("url",base(url)).put("models",ids);
    } finally { c.disconnect(); }
  }

  void stop() {
    HttpURLConnection c=pending;
    if(c!=null) new Thread(c::disconnect,"llama-stop").start();
  }

  // Keep the same framing as a local model, including across SSE chunks.
  private static final class Reply {
    boolean thinking, answering;
    void append(JSONObject delta, Consumer<String> emit) throws JSONException {
      if (delta == null) return;
      String key = delta.isNull("reasoning_content") ? "reasoning" : "reasoning_content";
      if (!answering && delta.opt(key) instanceof String && !delta.getString(key).isEmpty()) {
        if (!thinking) emit.accept("<think>");
        thinking = true;
        emit.accept(delta.getString(key));
      }
      if (!delta.isNull("content") && !delta.getString("content").isEmpty()) {
        if (thinking) emit.accept("</think>");
        thinking = false;
        answering = true;
        emit.accept(delta.getString("content"));
      }
    }
  }

  String chat(JSONObject request, BooleanSupplier stopped, Consumer<String> emit) throws Exception {
    JSONObject server=request.getJSONObject("server");
    HttpURLConnection c=open(server.getString("url"),"/chat/completions");
    pending=c;
    try {
      if(stopped.getAsBoolean()) return "cancelled";
      JSONObject body=new JSONObject().put("model",server.getString("model"))
          .put("messages",request.getJSONArray("messages")).put("stream",true)
          .put("max_tokens",Math.max(1,Math.min(4096,request.optInt("maxTokens",2048))));
      JSONObject sampling=request.optJSONObject("sampling");
      if(sampling!=null) body.put("temperature",sampling.optDouble("temp",0.7)).put("top_p",sampling.optDouble("topP",0.9));
      else body.put("temperature","precise".equals(request.optString("creativity"))?0.2:
          "creative".equals(request.optString("creativity"))?1.0:0.7);
      c.setDoOutput(true);
      c.setRequestMethod("POST");
      c.setRequestProperty("Content-Type","application/json; charset=utf-8");
      c.setRequestProperty("Accept","text/event-stream, application/json");
      try(OutputStream out=c.getOutputStream()) { out.write(body.toString().getBytes(StandardCharsets.UTF_8)); }
      try(BufferedReader reader=response(c)) {
        if(String.valueOf(c.getContentType()).contains("application/json")) {
          JSONObject choice=json(reader).getJSONArray("choices").getJSONObject(0);
          new Reply().append(choice.getJSONObject("message"), emit);
          return choice.optString("finish_reason","stop");
        }
        Reply reply = new Reply();
        String line;
        while(!stopped.getAsBoolean() && (line=reader.readLine())!=null) {
          if(!line.startsWith("data:")) continue;
          String data=line.substring(5).trim();
          if(data.equals("[DONE]")) return "stop";
          JSONObject packet=new JSONObject(data);
          if(packet.has("error")) throw new IOException("El servidor interrumpió la respuesta.");
          JSONArray options=packet.optJSONArray("choices");
          if(options==null || options.length()==0) continue;
          JSONObject choice=options.getJSONObject(0), delta=choice.optJSONObject("delta");
          reply.append(delta, emit);
          if(!choice.isNull("finish_reason")) return choice.getString("finish_reason");
        }
        if(stopped.getAsBoolean()) return "cancelled";
        throw new IOException("El servidor cerró la conexión antes de terminar.");
      }
    } finally { pending=null; c.disconnect(); }
  }
}
