package com.neuroquery.dto;

import java.util.UUID;

/**
 * Response returned by DELETE /api/documents/{id}.
 */
public record DeleteDocumentResponse(boolean deleted, UUID id) {}
