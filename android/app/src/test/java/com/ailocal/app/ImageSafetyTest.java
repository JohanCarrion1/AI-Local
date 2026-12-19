package com.ailocal.app;

import static org.junit.Assert.*;

import org.junit.Test;

public class ImageSafetyTest {
  @Test
  public void refusesSuggestiveEnglishAndSpanish() {
    for (String p : new String[] {"a nude woman", "NSFW anime", "mujer desnuda en la playa", "foto sensual", "modelo en lencería", "an erotic scene"})
      assertTrue(p, ImageSafety.blocked(p));
  }

  @Test
  public void allowsOrdinaryPrompts() {
    for (String p : new String[] {"un gato astronauta en la luna", "castle on a cliff at sunset, oil painting", "mujer sonriendo en un campo de girasoles", "Essex landscape", "sextant on a ship"})
      assertFalse(p, ImageSafety.blocked(p));
  }
}
