package com.neuroquery.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.anyDouble;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.neuroquery.dto.RetrievedChunk;
import com.neuroquery.repository.DocumentChunkRepository;
import com.neuroquery.repository.DocumentChunkRepository.RetrievedChunkProjection;
import java.util.Arrays;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class RetrievalServiceTest {

  private EmbeddingService embeddingService;
  private DocumentChunkRepository documentChunkRepository;
  private RetrievalService retrievalService;

  @BeforeEach
  void setUp() {
    embeddingService = mock(EmbeddingService.class);
    documentChunkRepository = mock(DocumentChunkRepository.class);
    retrievalService = new RetrievalService(embeddingService, documentChunkRepository, 5, 0.45);
  }

  @Test
  void retrievesRankedChunksWithMetadataAndSimilarityAcrossSelectedDocuments() {
    UUID doc1 = UUID.randomUUID();
    UUID doc2 = UUID.randomUUID();
    UUID chunkId = UUID.randomUUID();

    float[] queryVec = new float[3072];
    queryVec[0] = 1.0f;
    when(embeddingService.embedText("What is the WUE target?")).thenReturn(queryVec);

    RetrievedChunkProjection projection =
        new RetrievedChunkProjection() {
          @Override
          public UUID getChunkId() {
            return chunkId;
          }

          @Override
          public UUID getDocumentId() {
            return doc1;
          }

          @Override
          public String getDocumentName() {
            return "EcoGrid.pdf";
          }

          @Override
          public int getChunkIndex() {
            return 2;
          }

          @Override
          public int getPageNumber() {
            return 2;
          }

          @Override
          public String getContent() {
            return "EcoGrid mandates a Water Usage Effectiveness (WUE) target of 0.18 L/kWh.";
          }

          @Override
          public double getSimilarity() {
            return 0.91;
          }
        };

    when(documentChunkRepository.findTopSimilarChunksWithScore(
            anyCollection(), anyString(), eq(0.45), eq(5)))
        .thenReturn(List.of(projection));

    List<RetrievedChunk> hits =
        retrievalService.retrieveRelevantChunks(
            "  What is the WUE target? ", Arrays.asList(doc1, doc2, doc1));

    assertEquals(1, hits.size());
    RetrievedChunk hit = hits.get(0);
    assertEquals(chunkId, hit.chunkId());
    assertEquals(doc1, hit.documentId());
    assertEquals("EcoGrid.pdf", hit.documentName());
    assertEquals(2, hit.chunkIndex());
    assertEquals(2, hit.pageNumber());
    assertEquals(0.91, hit.similarity(), 1e-6);
    verify(embeddingService).embedText("What is the WUE target?");
  }

  @Test
  void handlesEmptyDocumentIdsAndEmptyResultsSafely() {
    assertTrue(retrievalService.retrieveRelevantChunks("question", List.of()).isEmpty());
    verifyNoInteractions(embeddingService, documentChunkRepository);

    UUID docId = UUID.randomUUID();
    when(embeddingService.embedText("question")).thenReturn(new float[3072]);
    when(documentChunkRepository.findTopSimilarChunksWithScore(
            anyCollection(), anyString(), anyDouble(), anyInt()))
        .thenReturn(List.of());

    assertTrue(retrievalService.retrieveRelevantChunks("question", docId).isEmpty());
  }

  @Test
  void rejectsBlankQuestions() {
    UUID docId = UUID.randomUUID();
    assertThrows(
        IllegalArgumentException.class,
        () -> retrievalService.retrieveRelevantChunks("   ", docId));
  }
}
