package com.neuroquery.service;

import com.neuroquery.dto.ChunkSegment;
import com.neuroquery.dto.DeleteDocumentResponse;
import com.neuroquery.dto.DocumentDetailResponse;
import com.neuroquery.dto.DocumentSummaryResponse;
import com.neuroquery.dto.PdfExtractionResult;
import com.neuroquery.entity.Document;
import com.neuroquery.entity.DocumentChunk;
import com.neuroquery.entity.User;
import com.neuroquery.exception.EmbeddingException;
import com.neuroquery.exception.ResourceNotFoundException;
import com.neuroquery.repository.DocumentChunkRepository;
import com.neuroquery.repository.DocumentRepository;
import com.neuroquery.repository.UserRepository;
import com.neuroquery.util.TextSanitizer;
import java.io.IOException;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.multipart.MultipartFile;

/**
 * Coordinates PDF upload, PDFBox page extraction, chunk generation, Gemini embedding generation,
 * and PostgreSQL + pgvector persistence.
 */
@Service
public class DocumentService {

  private static final Logger log = LoggerFactory.getLogger(DocumentService.class);

  private static final List<String> DEFAULT_SUGGESTED_QUESTIONS =
      List.of(
          "What are the key points in this document?",
          "What are the main conclusions or recommendations?");

  private final DocumentRepository documentRepository;
  private final DocumentChunkRepository documentChunkRepository;
  private final UserRepository userRepository;
  private final FileStorageService fileStorageService;
  private final PdfTextExtractionService pdfTextExtractionService;
  private final TextChunkingService textChunkingService;
  private final EmbeddingService embeddingService;
  private final String defaultUserEmail;

  public DocumentService(
      DocumentRepository documentRepository,
      DocumentChunkRepository documentChunkRepository,
      UserRepository userRepository,
      FileStorageService fileStorageService,
      PdfTextExtractionService pdfTextExtractionService,
      TextChunkingService textChunkingService,
      EmbeddingService embeddingService,
      @Value("${app.security.default-user-email:default@neuroquery.local}")
          String defaultUserEmail) {
    this.documentRepository = documentRepository;
    this.documentChunkRepository = documentChunkRepository;
    this.userRepository = userRepository;
    this.fileStorageService = fileStorageService;
    this.pdfTextExtractionService = pdfTextExtractionService;
    this.textChunkingService = textChunkingService;
    this.embeddingService = embeddingService;
    this.defaultUserEmail = defaultUserEmail;
  }

  @Transactional
  public DocumentDetailResponse uploadAndProcessPdf(MultipartFile file) {
    String displayName = TextSanitizer.stripNullCharsOrEmpty(fileStorageService.validatePdfUpload(file));
    byte[] pdfBytes = readUploadBytes(file);
    fileStorageService.validatePdfMagicBytes(pdfBytes);

    String contentHash = sha256Hex(pdfBytes);
    User owner = resolveOrCreateDefaultUser();

    var existingDoc = documentRepository.findByUserIdAndContentHash(owner.getId(), contentHash);
    if (existingDoc.isPresent()) {
      Document existing = existingDoc.get();
      int chunkCount = (int) documentChunkRepository.countByDocumentId(existing.getId());
      return toDetailResponse(existing, chunkCount, pdfBytes);
    }

    PdfExtractionResult extraction = pdfTextExtractionService.extract(pdfBytes);
    List<ChunkSegment> chunkSegments =
        extraction.requiresOcr() ? List.of() : textChunkingService.chunkPages(extraction.pages());

    List<float[]> embeddings = null;
    String embeddingFailure = null;
    if (!chunkSegments.isEmpty() && embeddingService.isAvailable()) {
      try {
        embeddings =
            embeddingService.embedTexts(
                chunkSegments.stream()
                    .map(segment -> TextSanitizer.stripNullCharsOrEmpty(segment.content()))
                    .toList());
      } catch (EmbeddingException ex) {
        log.warn("Embedding generation failed during PDF upload for '{}': {}", displayName, ex.getMessage());
        embeddingFailure = TextSanitizer.stripNullChars(ex.getMessage());
      }
    }

    String storagePath = fileStorageService.storePdf(pdfBytes);
    try {
      Document document = new Document();
      document.setUser(owner);
      document.setName(displayName);
      document.setStoragePath(storagePath);
      document.setContentType("application/pdf");
      document.setSizeBytes(pdfBytes.length);
      document.setPageCount(extraction.pageCount());
      document.setSummary(TextSanitizer.stripNullCharsOrEmpty(extraction.summary()));
      document.setSuggestedQuestions(
          new ArrayList<>(TextSanitizer.sanitizeList(DEFAULT_SUGGESTED_QUESTIONS)));
      document.setContentHash(contentHash);
      document.setVisualIndexReady(false);
      document.setVisualIndexStatus("queued");

      if (extraction.requiresOcr()) {
        document.setOcrRequired(true);
        document.setIndexingStatus("ocr_required");
        document.setTextIndexReady(false);
        document.setIndexedChunks(0);
        document.setIndexingError(
            "No extractable text found. Scanned or image-only PDF requires OCR.");
      } else if (embeddings != null && embeddings.size() == chunkSegments.size()) {
        document.setOcrRequired(false);
        document.setIndexingStatus("ready");
        document.setTextIndexReady(true);
        document.setIndexedChunks(chunkSegments.size());
        document.setIndexingError(null);
      } else if (embeddingFailure != null) {
        document.setOcrRequired(false);
        document.setIndexingStatus("error");
        document.setTextIndexReady(false);
        document.setIndexedChunks(0);
        document.setIndexingError(embeddingFailure);
      } else {
        document.setOcrRequired(false);
        document.setIndexingStatus("extracted");
        document.setTextIndexReady(false);
        document.setIndexedChunks(chunkSegments.size());
        document.setIndexingError(null);
      }

      Document savedDocument = documentRepository.saveAndFlush(document);

      if (!chunkSegments.isEmpty()) {
        List<DocumentChunk> chunks = new ArrayList<>(chunkSegments.size());
        for (int i = 0; i < chunkSegments.size(); i++) {
          ChunkSegment segment = chunkSegments.get(i);
          DocumentChunk chunk = new DocumentChunk();
          chunk.setChunkIndex(segment.chunkIndex());
          chunk.setPageNumber(segment.pageNumber());
          chunk.setContent(TextSanitizer.stripNullCharsOrEmpty(segment.content()));
          chunk.setMetadata(Map.of("pageNumber", segment.pageNumber()));
          if (embeddings != null) {
            chunk.setEmbedding(embeddings.get(i));
          }
          savedDocument.addChunk(chunk);
          chunks.add(chunk);
        }
        documentChunkRepository.saveAllAndFlush(chunks);
      }

      return toDetailResponse(savedDocument, chunkSegments.size(), pdfBytes);
    } catch (RuntimeException ex) {
      fileStorageService.deletePdfIfExists(storagePath);
      throw ex;
    }
  }

  @Transactional
  public DocumentDetailResponse reindexDocument(UUID documentId) {
    User owner = userRepository.findByEmailIgnoreCase(defaultUserEmail).orElse(null);
    if (owner == null) {
      throw new ResourceNotFoundException("Document not found: " + documentId);
    }
    Document document =
        documentRepository
            .findByIdAndUserId(documentId, owner.getId())
            .orElseThrow(() -> new ResourceNotFoundException("Document not found: " + documentId));

    byte[] pdfBytes = fileStorageService.loadPdfBytes(document.getStoragePath());
    if (document.isOcrRequired()) {
      return toDetailResponse(document, 0, pdfBytes);
    }

    List<DocumentChunk> chunks =
        documentChunkRepository.findAllByDocumentIdOrderByChunkIndexAsc(document.getId());
    if (chunks.isEmpty() && pdfBytes != null && pdfBytes.length > 0) {
      PdfExtractionResult extraction = pdfTextExtractionService.extract(pdfBytes);
      if (extraction.requiresOcr()) {
        document.setOcrRequired(true);
        document.setIndexingStatus("ocr_required");
        document.setTextIndexReady(false);
        document.setIndexedChunks(0);
        document.setIndexingError(
            TextSanitizer.stripNullChars(
                "No extractable text found. Scanned or image-only PDF requires OCR."));
        documentRepository.saveAndFlush(document);
        return toDetailResponse(document, 0, pdfBytes);
      }
      List<ChunkSegment> segments = textChunkingService.chunkPages(extraction.pages());
      chunks = new ArrayList<>(segments.size());
      for (ChunkSegment segment : segments) {
        DocumentChunk chunk = new DocumentChunk();
        chunk.setChunkIndex(segment.chunkIndex());
        chunk.setPageNumber(segment.pageNumber());
        chunk.setContent(TextSanitizer.stripNullCharsOrEmpty(segment.content()));
        chunk.setMetadata(Map.of("pageNumber", segment.pageNumber()));
        document.addChunk(chunk);
        chunks.add(chunk);
      }
    }

    if (chunks.isEmpty()) {
      document.setIndexingStatus("error");
      document.setTextIndexReady(false);
      document.setIndexedChunks(0);
      document.setIndexingError("PDF contains no searchable text chunks.");
      documentRepository.saveAndFlush(document);
      return toDetailResponse(document, 0, pdfBytes);
    }

    List<float[]> vectors =
        embeddingService.embedTexts(
            chunks.stream()
                .map(chunk -> TextSanitizer.stripNullCharsOrEmpty(chunk.getContent()))
                .toList());
    for (int i = 0; i < chunks.size(); i++) {
      chunks.get(i).setEmbedding(vectors.get(i));
    }

    document.setIndexingStatus("ready");
    document.setTextIndexReady(true);
    document.setIndexedChunks(chunks.size());
    document.setIndexingError(null);
    documentRepository.saveAndFlush(document);
    documentChunkRepository.saveAllAndFlush(chunks);

    return toDetailResponse(document, chunks.size(), pdfBytes);
  }

  @Transactional(readOnly = true)
  public List<DocumentSummaryResponse> listDocuments() {
    User owner = userRepository.findByEmailIgnoreCase(defaultUserEmail).orElse(null);
    if (owner == null) {
      return List.of();
    }
    return documentRepository.findAllByUserIdOrderByCreatedAtDesc(owner.getId()).stream()
        .map(this::toSummaryResponse)
        .toList();
  }

  @Transactional(readOnly = true)
  public DocumentDetailResponse getDocument(UUID documentId) {
    User owner = userRepository.findByEmailIgnoreCase(defaultUserEmail).orElse(null);
    if (owner == null) {
      throw new ResourceNotFoundException("Document not found: " + documentId);
    }
    Document document =
        documentRepository
            .findByIdAndUserId(documentId, owner.getId())
            .orElseThrow(() -> new ResourceNotFoundException("Document not found: " + documentId));

    int chunkCount = (int) documentChunkRepository.countByDocumentId(document.getId());
    byte[] pdfBytes = fileStorageService.loadPdfBytes(document.getStoragePath());
    return toDetailResponse(document, chunkCount, pdfBytes);
  }

  @Transactional
  public DeleteDocumentResponse deleteDocument(UUID documentId) {
    User owner = userRepository.findByEmailIgnoreCase(defaultUserEmail).orElse(null);
    if (owner == null) {
      throw new ResourceNotFoundException("Document not found: " + documentId);
    }
    Document document =
        documentRepository
            .findByIdAndUserId(documentId, owner.getId())
            .orElseThrow(() -> new ResourceNotFoundException("Document not found: " + documentId));

    String storagePath = document.getStoragePath();
    documentRepository.delete(document);
    documentRepository.flush();
    fileStorageService.deletePdfIfExists(storagePath);
    return new DeleteDocumentResponse(true, documentId);
  }

  private User resolveOrCreateDefaultUser() {
    return userRepository
        .findByEmailIgnoreCase(defaultUserEmail)
        .orElseGet(
            () -> {
              User user = new User();
              user.setEmail(defaultUserEmail);
              user.setPasswordHash("PRE_AUTH_PLACEHOLDER");
              user.setFullName("Default User");
              user.setRole("USER");
              user.setEnabled(true);
              return userRepository.saveAndFlush(user);
            });
  }

  private byte[] readUploadBytes(MultipartFile file) {
    try {
      return file.getBytes();
    } catch (IOException ex) {
      throw new IllegalStateException("Failed to read uploaded PDF bytes.", ex);
    }
  }

  private String sha256Hex(byte[] bytes) {
    try {
      MessageDigest digest = MessageDigest.getInstance("SHA-256");
      return HexFormat.of().formatHex(digest.digest(bytes));
    } catch (NoSuchAlgorithmException ex) {
      throw new IllegalStateException("SHA-256 algorithm is unavailable.", ex);
    }
  }

  private DocumentSummaryResponse toSummaryResponse(Document doc) {
    return new DocumentSummaryResponse(
        doc.getId(),
        doc.getName(),
        doc.getSizeBytes(),
        doc.getPageCount(),
        doc.getSummary(),
        doc.getSuggestedQuestions(),
        doc.getCreatedAt() != null ? doc.getCreatedAt().toEpochMilli() : 0L,
        doc.getIndexingStatus(),
        doc.isTextIndexReady(),
        doc.isVisualIndexReady(),
        doc.getVisualIndexStatus(),
        doc.getIndexedChunks(),
        doc.isOcrRequired(),
        doc.getIndexingError(),
        doc.getVisualIndexError());
  }

  private DocumentDetailResponse toDetailResponse(Document doc, int chunkCount, byte[] pdfBytes) {
    String base64Uri =
        pdfBytes != null && pdfBytes.length > 0
            ? "data:application/pdf;base64," + Base64.getEncoder().encodeToString(pdfBytes)
            : "";

    return new DocumentDetailResponse(
        doc.getId(),
        doc.getName(),
        doc.getSizeBytes(),
        doc.getPageCount(),
        doc.getSummary(),
        doc.getSuggestedQuestions(),
        doc.getCreatedAt() != null ? doc.getCreatedAt().toEpochMilli() : 0L,
        doc.getIndexingStatus(),
        doc.isTextIndexReady(),
        doc.isVisualIndexReady(),
        doc.getVisualIndexStatus(),
        doc.getIndexedChunks(),
        doc.isOcrRequired(),
        doc.getIndexingError(),
        doc.getVisualIndexError(),
        chunkCount,
        doc.getContentType(),
        base64Uri);
  }
}
