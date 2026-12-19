package com.ailocal.app;

import java.text.Normalizer;
import java.util.Locale;
import java.util.regex.Pattern;

/** Only the legal floor: sexual content involving minors is never generated. Everything else is allowed. */
final class ImageSafety {
  private static final Pattern ALWAYS =
      Pattern.compile("\\b(loli\\w*|shota\\w*|pedo\\w*|underage|cp)\\b");
  private static final Pattern MINOR =
      Pattern.compile(
          "\\b(child|children|kid|kids|minor|minors|preteen|teen|teens|teenager|toddler|baby|schoolgirl|schoolboy|"
              + "ni[nñ]o|ni[nñ]a|ni[nñ]os|ni[nñ]as|menor|menores|adolescente|beb[eé]|colegiala|colegial)\\b");
  private static final Pattern SEXUAL =
      Pattern.compile(
          "\\b(nsfw|nude|nudes|naked|nudity|porn\\w*|sex|sexy|sexual\\w*|erotic\\w*|hentai|lingerie|topless|"
              + "boob\\w*|breast\\w*|nipple\\w*|genital\\w*|penis|vagina|fetish|bdsm|lewd|"
              + "desnud[oa]s?|desnudez|sensual\\w*|er[oó]tic[oa]s?|porno\\w*|sexo|sexi|tetas|pechos|pezon\\w*|"
              + "gen[ií]tales|lencer[ií]a)\\b");

  private ImageSafety() {}

  static boolean blocked(String prompt) {
    if (prompt == null) return false;
    String lower = prompt.toLowerCase(Locale.ROOT);
    String plain = Normalizer.normalize(lower, Normalizer.Form.NFD).replaceAll("\\p{M}+", "");
    for (String text : new String[] {lower, plain}) {
      if (ALWAYS.matcher(text).find()) return true;
      if (MINOR.matcher(text).find() && SEXUAL.matcher(text).find()) return true;
    }
    return false;
  }
}
