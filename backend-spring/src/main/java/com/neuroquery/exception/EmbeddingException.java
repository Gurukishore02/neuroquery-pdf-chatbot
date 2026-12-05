package com.neuroquery.exception;

import org.springframework.http.HttpStatus;

/**
 * Thrown when Gemini embedding generation fails (missing API key, rate limits, upstream failure, or dimension mismatch).
 */
public class EmbeddingException extends RuntimeException {

  private final HttpStatus status;

  public EmbeddingException(String message, HttpStatus status) {
    super(message);
    this.status = status;
  }

  public EmbeddingException(String message, HttpStatus status, Throwable cause) {
    super(message, cause);
    this.status = status;
  }

  public HttpStatus getStatus() {
    return status;
  }
}
