package com.neuroquery.repository;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.neuroquery.dto.DocumentDetailResponse;
import com.neuroquery.entity.ChatConversation;
import com.neuroquery.entity.ChatMessage;
import com.neuroquery.entity.Document;
import com.neuroquery.entity.DocumentChunk;
import com.neuroquery.entity.User;
import com.neuroquery.service.DocumentService;
import com.neuroquery.support.PostgresAvailableCondition;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.apache.pdfbox.pdmodel.PDDocument;
import org.apache.pdfbox.pdmodel.PDPage;
import org.apache.pdfbox.pdmodel.PDPageContentStream;
import org.apache.pdfbox.pdmodel.font.PDType1Font;
import org.apache.pdfbox.pdmodel.font.Standard14Fonts;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.transaction.annotation.Transactional;

@SpringBootTest
@ExtendWith(PostgresAvailableCondition.class)
@Transactional
class PostgresPersistenceIntegrationTest {

  @Autowired private UserRepository userRepository;

  @Autowired private DocumentRepository documentRepository;

  @Autowired private DocumentChunkRepository documentChunkRepository;

  @Autowired private ChatConversationRepository chatConversationRepository;

  @Autowired private ChatMessageRepository chatMessageRepository;

  @Autowired private DocumentService documentService;

  @Autowired private JdbcTemplate jdbcTemplate;

  @Test
  void flywayMigrationsAndPgvectorExtensionAreActive() {
    Integer vectorExtCount =
        jdbcTemplate.queryForObject(
            "SELECT COUNT(*) FROM pg_extension WHERE extname = 'vector'", Integer.class);
    assertEquals(1, vectorExtCount);
  }

  @Test
  void persistsEntitiesChunksWith3072VectorAndChatHistory() {
    User user = new User();
    user.setEmail("test-" + UUID.randomUUID() + "@neuroquery.local");
    user.setPasswordHash("hashed-password-placeholder");
    user.setFullName("Test User");
    user = userRepository.saveAndFlush(user);
    assertNotNull(user.getId());
    assertNotNull(user.getCreatedAt());

    Document doc = new Document();
    doc.setUser(user);
    doc.setName("architecture.pdf");
    doc.setSizeBytes(2048);
    doc.setPageCount(2);
    doc.setSummary("Summary");
    doc.setSuggestedQuestions(List.of("What is NeuroQuery?"));
    doc.setContentHash("hash-" + UUID.randomUUID());
    doc.setIndexingStatus("ready");
    doc.setTextIndexReady(true);
    doc.setIndexedChunks(1);
    doc = documentRepository.saveAndFlush(doc);
    assertNotNull(doc.getId());

    float[] embedding = new float[DocumentChunk.EMBEDDING_DIMENSIONS];
    embedding[0] = 1.0f;

    DocumentChunk chunk = new DocumentChunk();
    doc.addChunk(chunk);
    chunk.setChunkIndex(1);
    chunk.setPageNumber(1);
    chunk.setContent("NeuroQuery uses 3072-dimensional Gemini embeddings.");
    chunk.setEmbedding(embedding);
    chunk.setMetadata(Map.of("source", "page-1"));
    chunk = documentChunkRepository.saveAndFlush(chunk);
    assertNotNull(chunk.getId());

    List<DocumentChunk> loadedChunks =
        documentChunkRepository.findAllByDocumentIdOrderByChunkIndexAsc(doc.getId());
    assertEquals(1, loadedChunks.size());
    assertEquals(DocumentChunk.EMBEDDING_DIMENSIONS, loadedChunks.get(0).getEmbedding().length);

    StringBuilder vecLiteral = new StringBuilder("[1.0");
    for (int i = 1; i < DocumentChunk.EMBEDDING_DIMENSIONS; i++) {
      vecLiteral.append(",0.0");
    }
    vecLiteral.append("]");
    List<DocumentChunk> similar =
        documentChunkRepository.findTopSimilarChunks(doc.getId(), vecLiteral.toString(), 0.5, 5);
    assertFalse(similar.isEmpty());

    ChatConversation conversation = new ChatConversation();
    conversation.setDocument(doc);
    conversation.setUser(user);
    conversation.setTitle("Architecture Q&A");
    conversation = chatConversationRepository.saveAndFlush(conversation);
    assertNotNull(conversation.getId());

    ChatMessage msg = new ChatMessage();
    msg.setConversation(conversation);
    msg.setRole("assistant");
    msg.setContent("It uses 3072 dimensions.");
    msg.setPageNumbers(List.of(1));
    msg.setRelevantExcerpt("NeuroQuery uses 3072-dimensional Gemini embeddings.");
    msg.setFoundInDocument(true);
    msg.setTopic("Embeddings");
    msg.setSuggestedFollowUps(List.of("Which index is used?"));
    msg = chatMessageRepository.saveAndFlush(msg);
    assertNotNull(msg.getId());

    List<ChatMessage> messages =
        chatMessageRepository.findAllByConversationIdOrderByCreatedAtAsc(conversation.getId());
    assertEquals(1, messages.size());
    assertTrue(messages.get(0).isFoundInDocument());
  }

  @Test
  void uploadsExtractsChunksAndDeletesMultiPagePdfInPostgres() throws IOException {
    byte[] pdfBytes;
    try (PDDocument pdf = new PDDocument();
        ByteArrayOutputStream out = new ByteArrayOutputStream()) {
      PDType1Font font = new PDType1Font(Standard14Fonts.FontName.HELVETICA);
      for (int p = 1; p <= 2; p++) {
        PDPage page = new PDPage();
        pdf.addPage(page);
        try (PDPageContentStream cs = new PDPageContentStream(pdf, page)) {
          cs.beginText();
          cs.setFont(font, 12);
          cs.newLineAtOffset(50, 700);
          cs.showText("Integration test page " + p + " content " + UUID.randomUUID());
          cs.endText();
        }
      }
      pdf.save(out);
      pdfBytes = out.toByteArray();
    }

    MockMultipartFile file =
        new MockMultipartFile("file", "integration-test.pdf", "application/pdf", pdfBytes);

    DocumentDetailResponse uploaded = documentService.uploadAndProcessPdf(file);
    assertNotNull(uploaded.id());
    assertEquals(2, uploaded.pageCount());
    assertEquals(2, uploaded.chunkCount());
    assertFalse(uploaded.ocrRequired());
    assertEquals("extracted", uploaded.indexingStatus());

    DocumentDetailResponse fetched = documentService.getDocument(uploaded.id());
    assertEquals(uploaded.id(), fetched.id());
    assertEquals(2, fetched.chunkCount());

    List<DocumentChunk> chunks =
        documentChunkRepository.findAllByDocumentIdOrderByChunkIndexAsc(uploaded.id());
    assertEquals(2, chunks.size());
    assertEquals(1, chunks.get(0).getPageNumber());
    assertEquals(2, chunks.get(1).getPageNumber());
    assertEquals(uploaded.id(), chunks.get(0).getDocument().getId());

    documentService.deleteDocument(uploaded.id());
    assertEquals(0L, documentChunkRepository.countByDocumentId(uploaded.id()));
    assertTrue(documentRepository.findById(uploaded.id()).isEmpty());
  }
}
