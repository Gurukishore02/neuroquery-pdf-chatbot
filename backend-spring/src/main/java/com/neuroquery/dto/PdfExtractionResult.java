package com.neuroquery.dto;

import java.util.List;

/**
 * Output of Apache PDFBox page-by-page extraction.
 */
public record PdfExtractionResult(
    int pageCount,
    List<ExtractedPage> pages,
    boolean requiresOcr,
    String summary
) {}
