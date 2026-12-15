package com.neuroquery.dto;

/**
 * Represents text and image presence extracted from a single 1-based PDF page.
 */
public record ExtractedPage(int pageNumber, String text, boolean hasImages) {}
