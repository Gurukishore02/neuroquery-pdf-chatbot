package com.neuroquery.dto;

import java.time.Instant;

/**
 * Standard response payload for the /api/health endpoint.
 */
public record HealthResponse(
    String status,
    String service,
    String version,
    Instant timestamp
) {}
