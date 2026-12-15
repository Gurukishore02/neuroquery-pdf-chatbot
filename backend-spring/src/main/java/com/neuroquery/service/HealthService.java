package com.neuroquery.service;

import com.neuroquery.dto.HealthResponse;
import java.time.Instant;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

/**
 * Provides application health metadata.
 */
@Service
public class HealthService {

  private final String applicationName;

  public HealthService(@Value("${spring.application.name:neuroquery-backend}") String applicationName) {
    this.applicationName = applicationName;
  }

  public HealthResponse getHealth() {
    return new HealthResponse("ok", applicationName, "0.0.1-SNAPSHOT", Instant.now());
  }
}
