package com.neuroquery.service;

import com.neuroquery.dto.RetrievedChunk;
import com.neuroquery.repository.DocumentChunkRepository;
import com.neuroquery.repository.DocumentChunkRepository.RetrievedChunkProjection;
import java.util.Collection;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Performs semantic vector retrieval over pgvector-backed document chunks using Gemini embeddings.
 */
@Service
public class RetrievalService {

  private final EmbeddingService embeddingService;
  private final DocumentChunkRepository documentChunkRepository;
  private final int defaultTopK;
  private final double defaultSimilarityThreshold;

  public RetrievalService(
      EmbeddingService embeddingService,
      DocumentChunkRepository documentChunkRepository,
      @Value("${app.rag.top-k:5}") int defaultTopK,
      @Value("${app.rag.similarity-threshold:0.45}") double defaultSimilarityThreshold) {
    if (defaultTopK <= 0) {
      throw new IllegalArgumentException("defaultTopK must be positive.");
    }
    this.embeddingService = embeddingService;
    this.documentChunkRepository = documentChunkRepository;
    this.defaultTopK = defaultTopK;
    this.defaultSimilarityThreshold = defaultSimilarityThreshold;
  }

  @Transactional(readOnly = true)
  public List<RetrievedChunk> retrieveRelevantChunks(String question, UUID documentId) {
    if (documentId == null) {
      return List.of();
    }
    return retrieveRelevantChunks(question, List.of(documentId), defaultTopK, defaultSimilarityThreshold);
  }

  @Transactional(readOnly = true)
  public List<RetrievedChunk> retrieveRelevantChunks(String question, Collection<UUID> documentIds) {
    return retrieveRelevantChunks(question, documentIds, defaultTopK, defaultSimilarityThreshold);
  }

  @Transactional(readOnly = true)
  public List<RetrievedChunk> retrieveRelevantChunks(
      String question, Collection<UUID> documentIds, int topK, double similarityThreshold) {
    if (question == null || question.isBlank()) {
      throw new IllegalArgumentException("Question must not be blank.");
    }
    if (topK <= 0) {
      throw new IllegalArgumentException("topK must be positive.");
    }
    if (documentIds == null || documentIds.isEmpty()) {
      return List.of();
    }

    Set<UUID> validIds = new LinkedHashSet<>();
    for (UUID id : documentIds) {
      if (id != null) {
        validIds.add(id);
      }
    }
    if (validIds.isEmpty()) {
      return List.of();
    }

    float[] queryEmbedding = embeddingService.embedText(question.trim());
    String queryVectorLiteral = EmbeddingService.toPgVectorLiteral(queryEmbedding);

    List<RetrievedChunkProjection> matches =
        documentChunkRepository.findTopSimilarChunksWithScore(
            validIds, queryVectorLiteral, similarityThreshold, topK);

    if (matches == null || matches.isEmpty()) {
      return List.of();
    }

    return matches.stream()
        .filter(Objects::nonNull)
        .map(
            row ->
                new RetrievedChunk(
                    row.getChunkId(),
                    row.getDocumentId(),
                    row.getDocumentName(),
                    row.getChunkIndex(),
                    row.getPageNumber(),
                    row.getContent(),
                    row.getSimilarity()))
        .toList();
  }
}
