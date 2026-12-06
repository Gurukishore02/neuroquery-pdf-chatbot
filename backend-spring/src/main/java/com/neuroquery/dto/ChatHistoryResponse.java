package com.neuroquery.dto;

import java.util.List;

/**
 * Envelope returned by GET /api/documents/{id}/chat.
 */
public record ChatHistoryResponse(List<ChatMessageResponse> messages) {}
