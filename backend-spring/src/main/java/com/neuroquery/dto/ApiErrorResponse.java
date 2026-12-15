package com.neuroquery.dto;

import java.time.Instant;

/**
 * Standard error response envelope returned by {@link com.neuroquery.exception.GlobalExceptionHandler}.
 */
public record ApiErrorResponse(
    int status,
    String error,
    String message,
    String path,
    Instant timestamp
) {}
