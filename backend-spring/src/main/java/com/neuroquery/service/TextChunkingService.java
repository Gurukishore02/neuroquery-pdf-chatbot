package com.neuroquery.service;

import com.neuroquery.dto.ChunkSegment;
import com.neuroquery.dto.ExtractedPage;
import com.neuroquery.util.TextSanitizer;
import java.util.ArrayList;
import java.util.List;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

/**
 * Splits extracted PDF pages into overlapping chunks while preserving exact 1-based page numbers.
 */
@Service
public class TextChunkingService {

  private final int maxChunkChars;
  private final int overlapChars;
  private final int minChunkChars;

  public TextChunkingService(
      @Value("${app.chunking.max-chars:3000}") int maxChunkChars,
      @Value("${app.chunking.overlap-chars:350}") int overlapChars,
      @Value("${app.chunking.min-chars:60}") int minChunkChars) {
    if (maxChunkChars <= 0) {
      throw new IllegalArgumentException("maxChunkChars must be positive.");
    }
    if (overlapChars < 0 || overlapChars >= maxChunkChars) {
      throw new IllegalArgumentException("overlapChars must be >= 0 and < maxChunkChars.");
    }
    if (minChunkChars < 0) {
      throw new IllegalArgumentException("minChunkChars must be >= 0.");
    }
    this.maxChunkChars = maxChunkChars;
    this.overlapChars = overlapChars;
    this.minChunkChars = minChunkChars;
  }

  public List<ChunkSegment> chunkPages(List<ExtractedPage> pages) {
    if (pages == null || pages.isEmpty()) {
      return List.of();
    }

    List<ChunkSegment> segments = new ArrayList<>();
    int chunkIndex = 1;

    for (ExtractedPage page : pages) {
      if (page == null || page.text() == null) {
        continue;
      }
      String normalized =
          TextSanitizer.stripNullCharsOrEmpty(page.text()).replaceAll("\\s+", " ").trim();
      if (normalized.isEmpty()) {
        continue;
      }

      if (normalized.length() <= maxChunkChars) {
        segments.add(new ChunkSegment(chunkIndex++, page.pageNumber(), normalized));
        continue;
      }

      int start = 0;
      while (start < normalized.length()) {
        int end = Math.min(start + maxChunkChars, normalized.length());
        if (end < normalized.length()) {
          int boundary = normalized.lastIndexOf(' ', end);
          if (boundary > start + (int) (maxChunkChars * 0.65)) {
            end = boundary;
          }
        }

        String slice = normalized.substring(start, end).trim();
        boolean isTrailingOverlapSliver =
            start > 0 && end >= normalized.length() && slice.length() < minChunkChars;
        if (!slice.isEmpty() && !isTrailingOverlapSliver) {
          segments.add(new ChunkSegment(chunkIndex++, page.pageNumber(), slice));
        }

        if (end >= normalized.length()) {
          break;
        }

        int nextStart = Math.max(start + 1, end - overlapChars);
        int nextBoundary = normalized.indexOf(' ', nextStart);
        start = (nextBoundary >= 0 && nextBoundary < end) ? nextBoundary + 1 : nextStart;
      }
    }

    return segments;
  }
}
