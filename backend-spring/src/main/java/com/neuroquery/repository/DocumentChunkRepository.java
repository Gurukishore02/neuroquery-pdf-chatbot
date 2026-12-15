package com.neuroquery.repository;

import com.neuroquery.entity.DocumentChunk;
import java.util.Collection;
import java.util.List;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface DocumentChunkRepository extends JpaRepository<DocumentChunk, UUID> {

  interface RetrievedChunkProjection {
    UUID getChunkId();

    UUID getDocumentId();

    String getDocumentName();

    int getChunkIndex();

    int getPageNumber();

    String getContent();

    double getSimilarity();
  }

  List<DocumentChunk> findAllByDocumentIdOrderByChunkIndexAsc(UUID documentId);

  long countByDocumentId(UUID documentId);

  @Modifying
  void deleteAllByDocumentId(UUID documentId);

  /**
   * Native pgvector cosine similarity search against the 3072-dimensional vector column.
   * Casts to halfvec(3072) to match the HNSW halfvec_cosine_ops expression index.
   */
  @Query(
      value =
          """
          SELECT dc.*
          FROM document_chunks dc
          WHERE dc.document_id = :documentId
            AND dc.embedding IS NOT NULL
            AND (1 - (dc.embedding::halfvec(3072) <=> CAST(:queryEmbedding AS halfvec(3072)))) >= :similarityThreshold
          ORDER BY dc.embedding::halfvec(3072) <=> CAST(:queryEmbedding AS halfvec(3072))
          LIMIT :matchCount
          """,
      nativeQuery = true)
  List<DocumentChunk> findTopSimilarChunks(
      @Param("documentId") UUID documentId,
      @Param("queryEmbedding") String queryEmbedding,
      @Param("similarityThreshold") double similarityThreshold,
      @Param("matchCount") int matchCount);

  /**
   * Semantic similarity search across one or more selected documents returning chunk metadata
   * and pgvector cosine similarity score.
   */
  @Query(
      value =
          """
          SELECT
            dc.id AS "chunkId",
            dc.document_id AS "documentId",
            d.name AS "documentName",
            dc.chunk_index AS "chunkIndex",
            dc.page_number AS "pageNumber",
            dc.content AS "content",
            (1 - (dc.embedding::halfvec(3072) <=> CAST(:queryEmbedding AS halfvec(3072)))) AS "similarity"
          FROM document_chunks dc
          JOIN documents d ON d.id = dc.document_id
          WHERE dc.document_id IN (:documentIds)
            AND dc.embedding IS NOT NULL
            AND (1 - (dc.embedding::halfvec(3072) <=> CAST(:queryEmbedding AS halfvec(3072)))) >= :similarityThreshold
          ORDER BY dc.embedding::halfvec(3072) <=> CAST(:queryEmbedding AS halfvec(3072))
          LIMIT :matchCount
          """,
      nativeQuery = true)
  List<RetrievedChunkProjection> findTopSimilarChunksWithScore(
      @Param("documentIds") Collection<UUID> documentIds,
      @Param("queryEmbedding") String queryEmbedding,
      @Param("similarityThreshold") double similarityThreshold,
      @Param("matchCount") int matchCount);
}
