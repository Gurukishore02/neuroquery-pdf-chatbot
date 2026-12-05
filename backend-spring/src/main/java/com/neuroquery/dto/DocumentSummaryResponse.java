package com.neuroquery.dto;

import java.util.List;
import java.util.UUID;

/**
 * Document summary DTO compatible with the NeuroQuery frontend library view.
 */
public record DocumentSummaryResponse(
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
    String visualIndexError
) {}
