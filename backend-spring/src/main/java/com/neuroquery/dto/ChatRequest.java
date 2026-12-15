package com.neuroquery.dto;

import java.util.List;
import java.util.UUID;

/**
 * Request payload for POST /api/chat.
 * Accepts either a single {@code documentId} (existing frontend) or multiple {@code documentIds}.
 */
public record ChatRequest(
    UUID documentId,
    List<UUID> documentIds,
    String question,
    List<ChatHistoryItem> history
) {}
