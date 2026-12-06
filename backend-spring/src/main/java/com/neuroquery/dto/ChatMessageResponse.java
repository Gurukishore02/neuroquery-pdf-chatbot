package com.neuroquery.dto;

import com.fasterxml.jackson.annotation.JsonProperty;
import java.util.List;
import java.util.UUID;

/**
 * Persisted message entry returned by GET /api/documents/{id}/chat.
 */
public record ChatMessageResponse(
    UUID id,
    String role,
    String text,
    List<Integer> pageNumbers,
    String relevantExcerpt,
    @JsonProperty("isFoundInDocument") boolean isFoundInDocument,
    String topic,
    List<String> suggestedFollowUps,
    List<Object> relatedVisuals,
    long timestamp
) {}
