package com.neuroquery.dto;

import java.util.List;

/**
 * Envelope returned by GET /api/documents.
 */
public record DocumentsListResponse(List<DocumentSummaryResponse> documents) {}
