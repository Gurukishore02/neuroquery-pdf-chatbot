package com.neuroquery.dto;

/**
 * Page-grounded text chunk produced by {@link com.neuroquery.service.TextChunkingService}.
 */
public record ChunkSegment(int chunkIndex, int pageNumber, String content) {}
