package com.ailocal.app;

import static org.junit.Assert.*;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import org.junit.Test;

public class SafeTextTest {
  @Test
  public void pathsStayInsideTheSharedFolder() {
    assertEquals("a/b.txt", SafeText.relativePath("./a//b.txt"));
    assertEquals("", SafeText.relativePath(" . "));
    assertEquals("x/y", SafeText.relativePath("x\\y"));
    for (String bad : new String[] {"../etc", "a/../../b", "/sdcard/x", "C:\\x", "~/x", "a/\0b"}) {
      try {
        SafeText.relativePath(bad);
        fail("accepted " + bad);
      } catch (IllegalArgumentException expected) {
      }
    }
  }

  @Test
  public void binaryIsRejectedAndTextDecoded() {
    assertNull(SafeText.decode(new byte[] {'P', 'K', 0, 1, 2}));
    assertEquals("hola ñ", SafeText.decode("hola ñ".getBytes(StandardCharsets.UTF_8)));
  }

  @Test
  public void truncatedMultibyteTextStillDecodes() {
    byte[] all = "ñññ".getBytes(StandardCharsets.UTF_8);
    String s = SafeText.decode(java.util.Arrays.copyOf(all, 5));
    assertEquals("ññ", s);
  }

  @Test
  public void readLimitedFlagsTruncation() throws Exception {
    SafeText.Chunk c = SafeText.readLimited(new ByteArrayInputStream(new byte[100]), 10);
    assertEquals(10, c.data.length);
    assertTrue(c.truncated);
    c = SafeText.readLimited(new ByteArrayInputStream(new byte[10]), 10);
    assertEquals(10, c.data.length);
    assertFalse(c.truncated);
  }

  @Test
  public void docxTextIsExtracted() throws Exception {
    ByteArrayOutputStream bytes = new ByteArrayOutputStream();
    try (ZipOutputStream zip = new ZipOutputStream(bytes)) {
      zip.putNextEntry(new ZipEntry("word/document.xml"));
      zip.write(
          "<w:document><w:p><w:r><w:t>Hola &amp; adiós</w:t></w:r></w:p><w:p><w:r><w:t>Dos</w:t></w:r></w:p></w:document>"
              .getBytes(StandardCharsets.UTF_8));
      zip.closeEntry();
    }
    assertEquals("Hola & adiós\nDos", SafeText.docxText(bytes.toByteArray()));
    assertNull(SafeText.docxText("no zip".getBytes(StandardCharsets.UTF_8)));
  }
}
