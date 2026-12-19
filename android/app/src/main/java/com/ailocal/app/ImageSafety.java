package com.ailocal.app;

import java.text.Normalizer;
import java.util.Locale;
import java.util.regex.Pattern;

/** Keeps the image generator family-friendly: sexual/explicit prompts are refused before any work. */
final class ImageSafety {
  private static final Pattern BLOCKED =
      Pattern.compile(
          "\\b(nsfw|nude|nudes|naked|nudity|porn\\w*|sex|sexy|sexual\\w*|erotic\\w*|hentai|lingerie|bikini|topless|"
              + "boob\\w*|breast\\w*|nipple\\w*|genital\\w*|penis|vagina|fetish|bdsm|seductive|lewd|cleavage|thong|"
              + "desnud[oa]s?|desnudez|sensual\\w*|er[oó]tic[oa]s?|porno\\w*|sexo|sexi|tetas|pechos|pezon\\w*|"
              + "gen[ií]tales|lencer[ií]a|provocativ[oa]s?|seductor\\w*|escote)\\b");

  private ImageSafety() {}

  static boolean blocked(String prompt) {
    if (prompt == null) return false;
    String plain =
        Normalizer.normalize(prompt.toLowerCase(Locale.ROOT), Normalizer.Form.NFD)
            .replaceAll("\\p{M}+", "");
    return BLOCKED.matcher(prompt.toLowerCase(Locale.ROOT)).find() || BLOCKED.matcher(plain).find();
  }
}
