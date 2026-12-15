package com.neuroquery.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.neuroquery.dto.ChunkSegment;
import com.neuroquery.dto.DocumentDetailResponse;
import com.neuroquery.dto.ExtractedPage;
import com.neuroquery.dto.PdfExtractionResult;
import com.neuroquery.entity.Document;
import com.neuroquery.entity.DocumentChunk;
import com.neuroquery.entity.User;
import com.neuroquery.exception.EmbeddingException;
import com.neuroquery.repository.DocumentChunkRepository;
import com.neuroquery.repository.DocumentRepository;
import com.neuroquery.repository.UserRepository;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.http.HttpStatus;
import org.springframework.mock.web.MockMultipartFile;

class DocumentServiceEmbeddingTest {

  private DocumentRepository documentRepository;
  private DocumentChunkRepository documentChunkRepository;
  private UserRepository userRepository;
  private FileStorageService fileStorageService;
  private PdfTextExtractionService pdfTextExtractionService;
  private TextChunkingService textChunkingService;
  private EmbeddingService embeddingService;
  private DocumentService documentService;

  @BeforeEach
  void setUp() {
    documentRepository = mock(DocumentRepository.class);
    documentChunkRepository = mock(DocumentChunkRepository.class);
    userRepository = mock(UserRepository.class);
    fileStorageService = mock(FileStorageService.class);
    pdfTextExtractionService = mock(PdfTextExtractionService.class);
    textChunkingService = mock(TextChunkingService.class);
    embeddingService = mock(EmbeddingService.class);

    documentService =
        new DocumentService(
            documentRepository,
            documentChunkRepository,
            userRepository,
            fileStorageService,
            pdfTextExtractionService,
            textChunkingService,
            embeddingService,
            "default@neuroquery.local");

    User user = new User();
    user.setId(UUID.randomUUID());
    user.setEmail("default@neuroquery.local");
    when(userRepository.findByEmailIgnoreCase("default@neuroquery.local"))
        .thenReturn(Optional.of(user));
    when(documentRepository.findByUserIdAndContentHash(any(), any())).thenReturn(Optional.empty());
    when(documentRepository.saveAndFlush(any(Document.class)))
        .thenAnswer(
            inv -> {
              Document d = inv.getArgument(0);
              if (d.getId() == null) {
                d.setId(UUID.randomUUID());
              }
              return d;
            });
    when(documentChunkRepository.saveAllAndFlush(anyList()))
        .thenAnswer(inv -> inv.getArgument(0));
  }

  @Test
  void generatesAndAttaches3072EmbeddingsOnUploadWhenGeminiIsConfigured() {
    MockMultipartFile file =
        new MockMultipartFile(
            "file", "report.pdf", "application/pdf", "%PDF-1.4\ntest".getBytes(StandardCharsets.US_ASCII));
    when(fileStorageService.validatePdfUpload(file)).thenReturn("report.pdf");
    when(fileStorageService.storePdf(any())).thenReturn("stored.pdf");
    when(pdfTextExtractionService.extract(any()))
        .thenReturn(
            new PdfExtractionResult(
                1, List.of(new ExtractedPage(1, "Chunk content", false)), false, "Chunk content"));
    when(textChunkingService.chunkPages(any()))
        .thenReturn(List.of(new ChunkSegment(1, 1, "Chunk content")));

    float[] vector = new float[3072];
    vector[0] = 0.9f;
    when(embeddingService.isAvailable()).thenReturn(true);
    when(embeddingService.embedTexts(List.of("Chunk content"))).thenReturn(List.of(vector));

    DocumentDetailResponse response = documentService.uploadAndProcessPdf(file);

    assertEquals("ready", response.indexingStatus());
    assertTrue(response.textIndexReady());
    assertEquals(1, response.indexedChunks());

    @SuppressWarnings("unchecked")
    ArgumentCaptor<List<DocumentChunk>> chunksCaptor = ArgumentCaptor.forClass(List.class);
    verify(documentChunkRepository).saveAllAndFlush(chunksCaptor.capture());
    DocumentChunk persisted = chunksCaptor.getValue().get(0);
    assertNotNull(persisted.getEmbedding());
    assertEquals(3072, persisted.getEmbedding().length);
  }

  @Test
  void preservesPdfUploadAndChunksWhenGeminiApiKeyIsMissing() {
    MockMultipartFile file =
        new MockMultipartFile(
            "file", "report.pdf", "application/pdf", "%PDF-1.4\ntest".getBytes(StandardCharsets.US_ASCII));
    when(fileStorageService.validatePdfUpload(file)).thenReturn("report.pdf");
    when(fileStorageService.storePdf(any())).thenReturn("stored.pdf");
    when(pdfTextExtractionService.extract(any()))
        .thenReturn(
            new PdfExtractionResult(
                1, List.of(new ExtractedPage(1, "Chunk content", false)), false, "Chunk content"));
    when(textChunkingService.chunkPages(any()))
        .thenReturn(List.of(new ChunkSegment(1, 1, "Chunk content")));
    when(embeddingService.isAvailable()).thenReturn(false);

    DocumentDetailResponse response = documentService.uploadAndProcessPdf(file);

    assertEquals("extracted", response.indexingStatus());
    assertFalse(response.textIndexReady());
    assertEquals(1, response.chunkCount());
    verify(embeddingService, never()).embedTexts(anyList());
  }

  @Test
  void keepsExtractedChunksWithErrorStatusWhenGeminiFailsDuringUpload() {
    MockMultipartFile file =
        new MockMultipartFile(
            "file", "report.pdf", "application/pdf", "%PDF-1.4\ntest".getBytes(StandardCharsets.US_ASCII));
    when(fileStorageService.validatePdfUpload(file)).thenReturn("report.pdf");
    when(fileStorageService.storePdf(any())).thenReturn("stored.pdf");
    when(pdfTextExtractionService.extract(any()))
        .thenReturn(
            new PdfExtractionResult(
                1, List.of(new ExtractedPage(1, "Chunk content", false)), false, "Chunk content"));
    when(textChunkingService.chunkPages(any()))
        .thenReturn(List.of(new ChunkSegment(1, 1, "Chunk content")));
    when(embeddingService.isAvailable()).thenReturn(true);
    when(embeddingService.embedTexts(anyList()))
        .thenThrow(new EmbeddingException("Rate limit exceeded", HttpStatus.TOO_MANY_REQUESTS));

    DocumentDetailResponse response = documentService.uploadAndProcessPdf(file);

    assertEquals("error", response.indexingStatus());
    assertFalse(response.textIndexReady());
    assertEquals("Rate limit exceeded", response.indexingError());
    assertEquals(1, response.chunkCount());
  }

  @Test
  void sanitizesNullCharactersFromSummaryChunksNameAndErrorBeforePersistence() {
    MockMultipartFile file =
        new MockMultipartFile(
            "file",
            "report\u0000.pdf",
            "application/pdf",
            "%PDF-1.4\ntest".getBytes(StandardCharsets.US_ASCII));
    when(fileStorageService.validatePdfUpload(file)).thenReturn("report\u0000.pdf");
    when(fileStorageService.storePdf(any())).thenReturn("stored.pdf");
    when(pdfTextExtractionService.extract(any()))
        .thenReturn(
            new PdfExtractionResult(
                1,
                List.of(new ExtractedPage(1, "Alpha\u0000 café €", false)),
                false,
                "Summary\u0000 café €"));
    when(textChunkingService.chunkPages(any()))
        .thenReturn(List.of(new ChunkSegment(1, 1, "Alpha\u0000 café €")));
    when(embeddingService.isAvailable()).thenReturn(true);
    when(embeddingService.embedTexts(List.of("Alpha café €")))
        .thenThrow(new EmbeddingException("Error\u0000 detail", HttpStatus.BAD_GATEWAY));

    DocumentDetailResponse response = documentService.uploadAndProcessPdf(file);

    assertEquals("report.pdf", response.name());
    assertEquals("Summary café €", response.summary());
    assertEquals("Error detail", response.indexingError());
    assertFalse(response.summary().contains("\u0000"));

    ArgumentCaptor<Document> docCaptor = ArgumentCaptor.forClass(Document.class);
    verify(documentRepository).saveAndFlush(docCaptor.capture());
    assertFalse(docCaptor.getValue().getSummary().contains("\u0000"));
    assertFalse(docCaptor.getValue().getName().contains("\u0000"));
    assertFalse(docCaptor.getValue().getIndexingError().contains("\u0000"));

    @SuppressWarnings("unchecked")
    ArgumentCaptor<List<DocumentChunk>> chunksCaptor = ArgumentCaptor.forClass(List.class);
    verify(documentChunkRepository).saveAllAndFlush(chunksCaptor.capture());
    assertEquals("Alpha café €", chunksCaptor.getValue().get(0).getContent());
    assertFalse(chunksCaptor.getValue().get(0).getContent().contains("\u0000"));
  }
}
