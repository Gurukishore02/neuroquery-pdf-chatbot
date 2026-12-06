package com.neuroquery.dto;

import java.util.UUID;

/**
 * Semantic search hit containing chunk text, source document metadata, page number, and cosine similarity.
 */
public record RetrievedChunk(
    UUID chunkId,
    UUID documentId,
    String documentName,
    int chunkIndex,
    int pageNumber,
    String content,
    double similarity
) {}
