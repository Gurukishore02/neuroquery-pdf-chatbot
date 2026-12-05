package com.neuroquery.controller;

import com.neuroquery.dto.DeleteDocumentResponse;
import com.neuroquery.dto.DocumentDetailResponse;
import com.neuroquery.dto.DocumentsListResponse;
import com.neuroquery.service.DocumentService;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

/**
 * REST endpoints for PDF upload, listing, retrieval, and deletion.
 */
@RestController
@RequestMapping("/api/documents")
public class DocumentController {

  private final DocumentService documentService;

  public DocumentController(DocumentService documentService) {
    this.documentService = documentService;
  }

  @PostMapping(value = "/upload", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
  public ResponseEntity<DocumentDetailResponse> uploadPdf(
      @RequestParam("file") MultipartFile file) {
    DocumentDetailResponse uploaded = documentService.uploadAndProcessPdf(file);
    return ResponseEntity.status(HttpStatus.CREATED).body(uploaded);
  }

  @GetMapping
  public ResponseEntity<DocumentsListResponse> listDocuments() {
    return ResponseEntity.ok(new DocumentsListResponse(documentService.listDocuments()));
  }

  @GetMapping("/{id}")
  public ResponseEntity<DocumentDetailResponse> getDocument(@PathVariable("id") UUID id) {
    return ResponseEntity.ok(documentService.getDocument(id));
  }

  @PostMapping("/{id}/reindex")
  public ResponseEntity<DocumentDetailResponse> reindexDocument(@PathVariable("id") UUID id) {
    return ResponseEntity.ok(documentService.reindexDocument(id));
  }

  @DeleteMapping("/{id}")
  public ResponseEntity<DeleteDocumentResponse> deleteDocument(@PathVariable("id") UUID id) {
    return ResponseEntity.ok(documentService.deleteDocument(id));
  }
}
