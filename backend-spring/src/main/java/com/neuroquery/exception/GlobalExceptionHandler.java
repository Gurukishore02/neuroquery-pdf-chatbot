package com.neuroquery.exception;

import com.neuroquery.dto.ApiErrorResponse;
import jakarta.servlet.http.HttpServletRequest;
import java.time.Instant;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;
import org.springframework.web.multipart.MaxUploadSizeExceededException;
import org.springframework.web.multipart.support.MissingServletRequestPartException;
import org.springframework.web.servlet.resource.NoResourceFoundException;

/**
 * Global exception handler translating uncaught exceptions into structured JSON error payloads.
 */
@RestControllerAdvice
public class GlobalExceptionHandler {

  @ExceptionHandler(InvalidUploadException.class)
  public ResponseEntity<ApiErrorResponse> handleInvalidUpload(
      InvalidUploadException ex, HttpServletRequest request) {
    return buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), request);
  }

  @ExceptionHandler(PdfProcessingException.class)
  public ResponseEntity<ApiErrorResponse> handlePdfProcessing(
      PdfProcessingException ex, HttpServletRequest request) {
    return buildError(ex.getStatus(), ex.getMessage(), request);
  }

  @ExceptionHandler(EmbeddingException.class)
  public ResponseEntity<ApiErrorResponse> handleEmbedding(
      EmbeddingException ex, HttpServletRequest request) {
    return buildError(ex.getStatus(), ex.getMessage(), request);
  }

  @ExceptionHandler(RagChatException.class)
  public ResponseEntity<ApiErrorResponse> handleRagChat(
      RagChatException ex, HttpServletRequest request) {
    return buildError(ex.getStatus(), ex.getMessage(), request);
  }

  @ExceptionHandler(DocumentNotReadyException.class)
  public ResponseEntity<ApiErrorResponse> handleDocumentNotReady(
      DocumentNotReadyException ex, HttpServletRequest request) {
    return buildError(HttpStatus.CONFLICT, ex.getMessage(), request);
  }

  @ExceptionHandler(ResourceNotFoundException.class)
  public ResponseEntity<ApiErrorResponse> handleResourceNotFound(
      ResourceNotFoundException ex, HttpServletRequest request) {
    return buildError(HttpStatus.NOT_FOUND, ex.getMessage(), request);
  }

  @ExceptionHandler(MaxUploadSizeExceededException.class)
  public ResponseEntity<ApiErrorResponse> handleMaxUploadSize(
      MaxUploadSizeExceededException ex, HttpServletRequest request) {
    return buildError(
        HttpStatus.CONTENT_TOO_LARGE, "Uploaded PDF exceeds the maximum allowed size.", request);
  }

  @ExceptionHandler({
    IllegalArgumentException.class,
    MissingServletRequestPartException.class,
    MethodArgumentTypeMismatchException.class
  })
  public ResponseEntity<ApiErrorResponse> handleBadRequest(
      Exception ex, HttpServletRequest request) {
    return buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), request);
  }

  @ExceptionHandler(NoResourceFoundException.class)
  public ResponseEntity<ApiErrorResponse> handleNotFound(
      NoResourceFoundException ex, HttpServletRequest request) {
    return buildError(HttpStatus.NOT_FOUND, ex.getMessage(), request);
  }

  @ExceptionHandler(Exception.class)
  public ResponseEntity<ApiErrorResponse> handleGenericException(
      Exception ex, HttpServletRequest request) {
    return buildError(HttpStatus.INTERNAL_SERVER_ERROR, ex.getMessage(), request);
  }

  private ResponseEntity<ApiErrorResponse> buildError(
      HttpStatus status, String message, HttpServletRequest request) {
    ApiErrorResponse body =
        new ApiErrorResponse(
            status.value(),
            status.getReasonPhrase(),
            message != null ? message : status.getReasonPhrase(),
            request.getRequestURI(),
            Instant.now());
    return ResponseEntity.status(status).body(body);
  }
}
