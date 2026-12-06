package com.neuroquery.exception;

/**
 * Thrown when a document is queried before its text embeddings are ready (HTTP 409 Conflict).
 */
public class DocumentNotReadyException extends RuntimeException {

  private final String indexingStatus;

  public DocumentNotReadyException(String message, String indexingStatus) {
    super(message);
    this.indexingStatus = indexingStatus;
  }

  public String getIndexingStatus() {
    return indexingStatus;
  }
}
