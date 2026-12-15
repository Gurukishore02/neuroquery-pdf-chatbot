package com.neuroquery.dto;

/**
 * Single conversation turn supplied in POST /api/chat history.
 */
public record ChatHistoryItem(String role, String text) {}
