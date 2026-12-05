package com.neuroquery.exception;

/**
 * Thrown when a multipart upload fails validation (empty file, size limit, extension, MIME, or magic bytes).
 */
public class InvalidUploadException extends RuntimeException {

  public InvalidUploadException(String message) {
    super(message);
  }
}
