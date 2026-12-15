package com.neuroquery.exception;

import org.springframework.http.HttpStatus;

/**
 * Thrown when Apache PDFBox fails to parse a corrupted or password-protected PDF.
 */
public class PdfProcessingException extends RuntimeException {

  private final HttpStatus status;

  public PdfProcessingException(String message, HttpStatus status) {
    super(message);
    this.status = status;
  }

  public PdfProcessingException(String message, HttpStatus status, Throwable cause) {
    super(message, cause);
    this.status = status;
  }

  public HttpStatus getStatus() {
    return status;
  }
}
