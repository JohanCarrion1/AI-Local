package com.ailocal.app;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Comparator;
import java.util.UUID;

/** Called only on the inference worker. History lives independently of these disposable snapshots. */
final class ConversationCache {
  private final File dir;
  private File current;

  ConversationCache(File root) {
    dir = new File(root, "kv");
  }

  private static String key(String value) {
    return UUID.nameUUIDFromBytes(value.getBytes(StandardCharsets.UTF_8)).toString();
  }

  void select(String session, String weights, int context, boolean reload) {
    File next = new File(dir, key(session) + "-" + key(weights) + "-" + context + ".bin");
    if (!reload && next.equals(current)) return;
    current = next;
    Engine.clearCache();
    if (next.isFile()) {
      if (Engine.loadCache(next.getPath()) == 0) next.delete();
      else next.setLastModified(System.currentTimeMillis());
    }
  }

  void save() {
    if (current == null || (!dir.isDirectory() && !dir.mkdirs())) return;
    File temp = new File(dir, "saving.tmp");
    try {
      if (dir.getUsableSpace() < 256L * 1024 * 1024) return;
      // Android rename replaces the old snapshot atomically, even for equal-length replies.
      if (Engine.saveCache(temp.getPath()) == 0 || !temp.renameTo(current)) return;
      File[] files = dir.listFiles((d, name) -> name.endsWith(".bin"));
      if (files == null) return;
      Arrays.sort(files, Comparator.comparingLong(File::lastModified).reversed());
      long bytes = current.length();
      int count = 1;
      for (File file : files) {
        if (file.equals(current)) continue;
        bytes += file.length();
        if (++count > 3 || bytes > 768L * 1024 * 1024) file.delete();
      }
    } finally {
      temp.delete();
    }
  }

  void forget(String session) {
    String prefix = session.isEmpty() ? "" : key(session) + "-";
    if (current != null && current.getName().startsWith(prefix)) {
      Engine.clearCache();
      current = null;
    }
    File[] files = dir.listFiles();
    if (files != null)
      for (File file : files) if (file.getName().startsWith(prefix)) file.delete();
  }
}
