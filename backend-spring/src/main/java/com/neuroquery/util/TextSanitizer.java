package com.neuroquery.util;

import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Sanitizes text values before PostgreSQL UTF-8 persistence without altering legitimate Unicode text.
 */
public final class TextSanitizer {

  private TextSanitizer() {}

  /**
   * Removes NUL characters ({@code \u0000}) rejected by PostgreSQL UTF-8 encoding.
   */
  public static String stripNullChars(String text) {
    if (text == null || text.indexOf('\u0000') < 0) {
      return text;
    }
    return text.replace("\u0000", "");
  }

  public static String stripNullCharsOrEmpty(String text) {
    String sanitized = stripNullChars(text);
    return sanitized != null ? sanitized : "";
  }

  public static List<String> sanitizeList(List<String> items) {
    if (items == null || items.isEmpty()) {
      return List.of();
    }
    return items.stream()
        .map(TextSanitizer::stripNullCharsOrEmpty)
        .filter(item -> !item.isBlank())
        .toList();
  }

  public static Map<String, Object> sanitizeMetadata(Map<String, Object> metadata) {
    if (metadata == null || metadata.isEmpty()) {
      return metadata;
    }
    boolean hasNullChar = false;
    for (Map.Entry<String, Object> entry : metadata.entrySet()) {
      if ((entry.getKey() != null && entry.getKey().indexOf('\u0000') >= 0)
          || (entry.getValue() instanceof String str && str.indexOf('\u0000') >= 0)) {
        hasNullChar = true;
        break;
      }
    }
    if (!hasNullChar) {
      return metadata;
    }
    Map<String, Object> sanitized = new HashMap<>(metadata.size());
    for (Map.Entry<String, Object> entry : metadata.entrySet()) {
      String key = stripNullChars(entry.getKey());
      Object value =
          entry.getValue() instanceof String str ? stripNullChars(str) : entry.getValue();
      sanitized.put(key, value);
    }
    return sanitized;
  }
}
