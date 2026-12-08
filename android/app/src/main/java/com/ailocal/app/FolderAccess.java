package com.ailocal.app;

import android.content.ContentResolver;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.webkit.MimeTypeMap;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * File tools confined to one folder the user granted through the system picker. The model can
 * list, read, write and create folders; deletion is intentionally not offered.
 */
final class FolderAccess {
  static final int MAX_READ_CHARS = 20000;
  static final int MAX_WRITE_BYTES = 1024 * 1024;
  private static final int MAX_ENTRIES = 200;

  private final ContentResolver resolver;
  private final Uri tree;

  FolderAccess(ContentResolver resolver, Uri tree) {
    this.resolver = resolver;
    this.tree = tree;
  }

  String rootName() {
    Uri root = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree));
    try (Cursor c =
        resolver.query(root, new String[] {DocumentsContract.Document.COLUMN_DISPLAY_NAME}, null, null, null)) {
      if (c != null && c.moveToFirst()) return c.getString(0);
    } catch (RuntimeException ignored) {
    }
    return "carpeta";
  }

  /** Runs one tool request; never throws, errors come back as {ok:false,error}. */
  JSONObject run(JSONObject req) {
    JSONObject out = new JSONObject();
    try {
      String op = req.optString("op");
      String path = SafeText.relativePath(req.optString("path"));
      out.put("op", op).put("path", path.isEmpty() ? "." : path);
      switch (op) {
        case "list":
          out.put("result", list(path));
          break;
        case "read":
          read(path, out);
          break;
        case "write":
          out.put("result", write(path, req.optString("content")));
          break;
        case "mkdir":
          mkdirs(path);
          out.put("result", "Carpeta lista.");
          break;
        default:
          throw new IllegalArgumentException("Acción desconocida: " + op);
      }
      out.put("ok", true);
    } catch (Exception e) {
      try {
        out.put("ok", false).put("error", e.getMessage() == null ? e.toString() : e.getMessage());
      } catch (JSONException ignored) {
      }
    }
    return out;
  }

  private static final class Doc {
    String id, name, mime;
    long size;

    boolean dir() {
      return DocumentsContract.Document.MIME_TYPE_DIR.equals(mime);
    }
  }

  private Doc rootDoc() {
    Doc d = new Doc();
    d.id = DocumentsContract.getTreeDocumentId(tree);
    d.mime = DocumentsContract.Document.MIME_TYPE_DIR;
    d.name = "";
    return d;
  }

  private java.util.List<Doc> children(Doc parent) {
    java.util.List<Doc> out = new java.util.ArrayList<>();
    Uri uri = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parent.id);
    String[] cols = {
      DocumentsContract.Document.COLUMN_DOCUMENT_ID,
      DocumentsContract.Document.COLUMN_DISPLAY_NAME,
      DocumentsContract.Document.COLUMN_MIME_TYPE,
      DocumentsContract.Document.COLUMN_SIZE
    };
    try (Cursor c = resolver.query(uri, cols, null, null, null)) {
      while (c != null && c.moveToNext()) {
        Doc d = new Doc();
        d.id = c.getString(0);
        d.name = c.getString(1);
        d.mime = c.getString(2);
        d.size = c.isNull(3) ? -1 : c.getLong(3);
        out.add(d);
      }
    }
    return out;
  }

  private Doc child(Doc parent, String name) {
    for (Doc d : children(parent)) if (name.equals(d.name)) return d;
    return null;
  }

  private Doc find(String path) {
    Doc cur = rootDoc();
    if (path.isEmpty()) return cur;
    for (String part : path.split("/")) {
      cur = child(cur, part);
      if (cur == null) throw new IllegalArgumentException("No existe: " + path);
    }
    return cur;
  }

  private Uri uri(Doc d) {
    return DocumentsContract.buildDocumentUriUsingTree(tree, d.id);
  }

  private String list(String path) {
    Doc dir = find(path);
    if (!dir.dir()) throw new IllegalArgumentException(path + " es un archivo, no una carpeta.");
    java.util.List<Doc> items = children(dir);
    java.util.Collections.sort(
        items, (a, b) -> a.dir() != b.dir() ? (a.dir() ? -1 : 1) : a.name.compareToIgnoreCase(b.name));
    StringBuilder sb = new StringBuilder();
    int n = 0;
    for (Doc d : items) {
      if (n++ >= MAX_ENTRIES) {
        sb.append("… (").append(items.size() - MAX_ENTRIES).append(" más)\n");
        break;
      }
      sb.append(d.dir() ? "[carpeta] " : "[archivo] ").append(d.name);
      if (!d.dir() && d.size >= 0) sb.append("  (").append(d.size).append(" B)");
      sb.append('\n');
    }
    return sb.length() == 0 ? "(vacía)" : sb.toString().trim();
  }

  private void read(String path, JSONObject out) throws IOException, JSONException {
    Doc f = find(path);
    if (f.dir()) throw new IllegalArgumentException(path + " es una carpeta; usa list.");
    try (InputStream in = resolver.openInputStream(uri(f))) {
      if (in == null) throw new IOException("No se pudo abrir " + path);
      SafeText.Chunk chunk = SafeText.readLimited(in, SafeText.MAX_READ_BYTES);
      String text =
          path.toLowerCase().endsWith(".docx") ? SafeText.docxText(chunk.data) : SafeText.decode(chunk.data);
      if (text == null) throw new IllegalArgumentException("Archivo binario: solo puedo leer texto o .docx.");
      boolean cut = chunk.truncated;
      if (text.length() > MAX_READ_CHARS) {
        text = text.substring(0, MAX_READ_CHARS);
        cut = true;
      }
      out.put("result", text).put("truncated", cut);
    }
  }

  private Doc mkdirs(String path) throws IOException {
    Doc cur = rootDoc();
    if (path.isEmpty()) return cur;
    for (String part : path.split("/")) {
      Doc next = child(cur, part);
      if (next == null) {
        Uri made =
            DocumentsContract.createDocument(
                resolver, uri(cur), DocumentsContract.Document.MIME_TYPE_DIR, part);
        if (made == null) throw new IOException("No se pudo crear la carpeta " + part);
        next = child(cur, part);
        if (next == null) throw new IOException("No se pudo crear la carpeta " + part);
      } else if (!next.dir()) {
        throw new IllegalArgumentException(part + " ya existe como archivo.");
      }
      cur = next;
    }
    return cur;
  }

  private String write(String path, String content) throws IOException {
    if (path.isEmpty()) throw new IllegalArgumentException("Falta el nombre del archivo.");
    byte[] bytes = content.getBytes(StandardCharsets.UTF_8);
    if (bytes.length > MAX_WRITE_BYTES) throw new IllegalArgumentException("Archivo demasiado grande (máx. 1 MB).");
    int cut = path.lastIndexOf('/');
    Doc parent = mkdirs(cut < 0 ? "" : path.substring(0, cut));
    String name = path.substring(cut + 1);
    Doc existing = child(parent, name);
    Uri target;
    boolean created = existing == null;
    if (existing != null) {
      if (existing.dir()) throw new IllegalArgumentException(name + " es una carpeta.");
      target = uri(existing);
    } else {
      String ext = MimeTypeMap.getFileExtensionFromUrl(name.replace(" ", "_"));
      String mime = ext.isEmpty() ? null : MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext.toLowerCase());
      target = DocumentsContract.createDocument(resolver, uri(parent), mime == null ? "application/octet-stream" : mime, name);
      if (target == null) throw new IOException("No se pudo crear " + name);
    }
    try (OutputStream o = resolver.openOutputStream(target, "wt")) {
      if (o == null) throw new IOException("No se pudo escribir " + name);
      o.write(bytes);
    }
    return (created ? "Creado " : "Actualizado ") + path + " (" + bytes.length + " B).";
  }

}
