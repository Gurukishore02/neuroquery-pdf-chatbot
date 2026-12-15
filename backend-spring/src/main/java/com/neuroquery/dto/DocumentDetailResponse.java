package com.neuroquery.dto;

import java.util.List;
import java.util.UUID;

/**
 * Detailed document response returned by POST /api/documents/upload and GET /api/documents/{id}.
 */
public record DocumentDetailResponse(
    UUID id,
    String name,
    long size,
    int pageCount,
    String summary,
    List<String> suggestedQuestions,
    long uploadedAt,
    String indexingStatus,
    boolean textIndexReady,
    boolean visualIndexReady,
    String visualIndexStatus,
    int indexedChunks,
    boolean ocrRequired,
    String indexingError,
    String visualIndexError,
    int chunkCount,
    String contentType,
    String base64
) {}
