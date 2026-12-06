package com.neuroquery.dto;

import com.fasterxml.jackson.annotation.JsonProperty;
import java.util.List;

/**
 * Grounded Q&A response returned by POST /api/chat, compatible with the React frontend.
 */
public record ChatResponse(
    String answer,
    List<Integer> pageNumbers,
    String relevantExcerpt,
    @JsonProperty("isFoundInDocument") boolean isFoundInDocument,
    String topic,
    List<String> suggestedFollowUps,
    List<Object> relatedVisuals
) {}
