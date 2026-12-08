package com.ailocal.app;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/** Pure helpers shared by file attachments and the folder tools (unit-tested, no Android types). */
final class SafeText {
  static final int MAX_READ_BYTES = 256 * 1024;

  private SafeText() {}

  /** Reads at most {@code max} bytes; the boolean in {@link Chunk} tells if more was available. */
  static Chunk readLimited(InputStream in, int max) throws IOException {
    ByteArrayOutputStream out = new ByteArrayOutputStream(Math.min(max, 8192));
    byte[] buf = new byte[8192];
    int total = 0, n;
    boolean more = false;
    while ((n = in.read(buf)) > 0) {
      int take = Math.min(n, max - total);
      out.write(buf, 0, take);
      total += take;
      if (take < n || total >= max) {
        more = in.read() >= 0 || take < n;
        break;
      }
    }
    return new Chunk(out.toByteArray(), more);
  }

  static final class Chunk {
    final byte[] data;
    final boolean truncated;

    Chunk(byte[] data, boolean truncated) {
      this.data = data;
      this.truncated = truncated;
    }
  }

  /** Decodes text, or returns null when the bytes look binary. */
  static String decode(byte[] data) {
    int probe = Math.min(data.length, 4096);
    for (int i = 0; i < probe; i++) if (data[i] == 0) return null;
    try {
      return StandardCharsets.UTF_8
          .newDecoder()
          .onMalformedInput(CodingErrorAction.REPORT)
          .onUnmappableCharacter(CodingErrorAction.REPORT)
          .decode(java.nio.ByteBuffer.wrap(data))
          .toString();
    } catch (CharacterCodingException e) {
      // Truncation may cut a multibyte character; accept lossy text only if it is mostly valid.
      String lossy = new String(data, StandardCharsets.UTF_8);
      int bad = 0;
      for (int i = 0; i < lossy.length(); i++) if (lossy.charAt(i) == '\uFFFD') bad++;
      if (bad <= 4 || bad * 200 < lossy.length()) return lossy.replace("\uFFFD", "");
      return new String(data, StandardCharsets.ISO_8859_1);
    }
  }

  /** Text of a .docx (WordprocessingML) without external libraries; null when not a docx. */
  static String docxText(byte[] data) {
    try (ZipInputStream zip = new ZipInputStream(new ByteArrayInputStream(data))) {
      ZipEntry entry;
      while ((entry = zip.getNextEntry()) != null) {
        if (!entry.getName().equals("word/document.xml")) continue;
        Chunk xml = readLimited(zip, 4 * 1024 * 1024);
        String s = new String(xml.data, StandardCharsets.UTF_8);
        s = s.replaceAll("</w:p>", "\n").replaceAll("<w:tab/>", "\t").replaceAll("<w:br/>", "\n");
        s = s.replaceAll("<[^>]+>", "");
        s =
            s.replace("&lt;", "<")
                .replace("&gt;", ">")
                .replace("&quot;", "\"")
                .replace("&apos;", "'")
                .replace("&amp;", "&");
        return s.replaceAll("\n{3,}", "\n\n").trim();
      }
    } catch (IOException ignored) {
    }
    return null;
  }

  /**
   * Validates a model-supplied relative path. Returns the normalised path ("" is the root), or
   * throws IllegalArgumentException with a message the model can act on.
   */
  static String relativePath(String raw) {
    if (raw == null) return "";
    String p = raw.trim().replace('\\', '/');
    if (p.length() > 300) throw new IllegalArgumentException("Ruta demasiado larga.");
    if (p.indexOf('\0') >= 0) throw new IllegalArgumentException("Ruta inválida.");
    if (p.startsWith("/") || p.matches("^[A-Za-z]:.*") || p.startsWith("~"))
      throw new IllegalArgumentException("Usa rutas relativas a la carpeta compartida.");
    List<String> out = new ArrayList<>();
    for (String part : p.split("/")) {
      if (part.isEmpty() || part.equals(".")) continue;
      if (part.equals("..")) throw new IllegalArgumentException("No se permite '..' en rutas.");
      out.add(part);
    }
    return String.join("/", out);
  }
}
