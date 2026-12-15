package com.neuroquery.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.neuroquery.dto.ChunkSegment;
import com.neuroquery.dto.ExtractedPage;
import java.util.List;
import org.junit.jupiter.api.Test;

class TextChunkingServiceTest {

  @Test
  void chunksMultiPageTextWithOverlapAndPreservesPageNumbers() {
    TextChunkingService service = new TextChunkingService(120, 25, 20);

    String longPage1 =
        "NeuroQuery extracts multi-page PDF content accurately using Apache PDFBox. "
            + "Each chunk preserves its exact page number so users can verify source citations directly.";
    String shortPage2 = "Page two summary sentence.";

    List<ChunkSegment> chunks =
        service.chunkPages(
            List.of(
                new ExtractedPage(1, longPage1, false),
                new ExtractedPage(2, "   ", false),
                new ExtractedPage(3, shortPage2, false)));

    assertTrue(chunks.size() >= 3);
    assertEquals(1, chunks.get(0).chunkIndex());
    assertEquals(1, chunks.get(0).pageNumber());
    assertEquals(1, chunks.get(1).pageNumber());

    ChunkSegment lastChunk = chunks.get(chunks.size() - 1);
    assertEquals(chunks.size(), lastChunk.chunkIndex());
    assertEquals(3, lastChunk.pageNumber());
    assertEquals(shortPage2, lastChunk.content());

    for (ChunkSegment chunk : chunks) {
      assertFalse(chunk.content().isBlank());
      assertTrue(chunk.content().length() <= 120);
    }
  }

  @Test
  void skipsEmptyPagesAndProducesNoEmptyChunks() {
    TextChunkingService service = new TextChunkingService(3000, 350, 60);

    List<ChunkSegment> chunks =
        service.chunkPages(
            List.of(new ExtractedPage(1, "", true), new ExtractedPage(2, "   \n\t ", false)));

    assertTrue(chunks.isEmpty());
  }

  @Test
  void stripsNullCharactersFromChunksWhilePreservingUnicode() {
    TextChunkingService service = new TextChunkingService(3000, 350, 10);

    List<ChunkSegment> chunks =
        service.chunkPages(
            List.of(
                new ExtractedPage(1, "\u0000\u0000", false),
                new ExtractedPage(2, "Valid\u0000 text with café\u0000 €100", false)));

    assertEquals(1, chunks.size());
    assertEquals(2, chunks.get(0).pageNumber());
    assertEquals("Valid text with café €100", chunks.get(0).content());
    assertFalse(chunks.get(0).content().contains("\u0000"));
  }
}
