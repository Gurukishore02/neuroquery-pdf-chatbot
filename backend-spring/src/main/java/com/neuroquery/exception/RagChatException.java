package com.neuroquery.exception;

import org.springframework.http.HttpStatus;

/**
 * Thrown when Gemini chat generation fails (missing API key, rate limits, or upstream failure).
 */
public class RagChatException extends RuntimeException {

  private final HttpStatus status;

  public RagChatException(String message, HttpStatus status) {
    super(message);
    this.status = status;
  }

  public RagChatException(String message, HttpStatus status, Throwable cause) {
    super(message, cause);
    this.status = status;
  }

  public HttpStatus getStatus() {
    return status;
  }
}
