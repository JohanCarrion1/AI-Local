package com.ailocal.app;

import static org.junit.Assert.*;

import org.junit.Test;

public class ImageSafetyTest {
  @Test
  public void refusesSexualContentWithMinors() {
    for (String p : new String[] {"nude teen girl", "niña desnuda", "loli", "sexy schoolgirl", "adolescente en lencería"})
      assertTrue(p, ImageSafety.blocked(p));
  }

  @Test
  public void allowsEverythingElse() {
    for (String p : new String[] {"mujer adulta desnuda, arte clásico", "NSFW anime adult", "un gato astronauta", "niños jugando en un parque", "Essex landscape"})
      assertFalse(p, ImageSafety.blocked(p));
  }
}
