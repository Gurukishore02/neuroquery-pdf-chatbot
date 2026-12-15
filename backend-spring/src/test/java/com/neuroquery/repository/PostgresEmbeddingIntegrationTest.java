package com.neuroquery.repository;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.when;

import com.neuroquery.dto.DocumentDetailResponse;
import com.neuroquery.entity.DocumentChunk;
import com.neuroquery.service.DocumentService;
import com.neuroquery.service.EmbeddingService;
import com.neuroquery.support.PostgresAvailableCondition;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.apache.pdfbox.pdmodel.PDDocument;
import org.apache.pdfbox.pdmodel.PDPage;
import org.apache.pdfbox.pdmodel.PDPageContentStream;
import org.apache.pdfbox.pdmodel.font.PDType1Font;
import org.apache.pdfbox.pdmodel.font.Standard14Fonts;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.ai.embedding.Embedding;
import org.springframework.ai.embedding.EmbeddingModel;
import org.springframework.ai.embedding.EmbeddingRequest;
import org.springframework.ai.embedding.EmbeddingResponse;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.annotation.Transactional;

@SpringBootTest
@ExtendWith(PostgresAvailableCondition.class)
@Transactional
class PostgresEmbeddingIntegrationTest {

  @MockitoBean private EmbeddingModel embeddingModel;

  @Autowired private DocumentService documentService;

  @Autowired private DocumentChunkRepository documentChunkRepository;

  @Test
  void uploadsPdfGenerates3072EmbeddingsStoresAndRetrievesFromPgvector() throws IOException {
    when(embeddingModel.call(any(EmbeddingRequest.class)))
        .thenAnswer(
            invocation -> {
              EmbeddingRequest request = invocation.getArgument(0);
              List<Embedding> results = new ArrayList<>();
              for (int i = 0; i < request.getInstructions().size(); i++) {
                String text = request.getInstructions().get(i);
                float[] vec = new float[DocumentChunk.EMBEDDING_DIMENSIONS];
                if (text.contains("solar")) {
                  vec[0] = 1.0f;
                } else {
                  vec[1] = 1.0f;
                }
                results.add(new Embedding(vec, i));
              }
              return new EmbeddingResponse(results);
            });

    byte[] pdfBytes;
    try (PDDocument pdf = new PDDocument();
        ByteArrayOutputStream out = new ByteArrayOutputStream()) {
      PDType1Font font = new PDType1Font(Standard14Fonts.FontName.HELVETICA);
      String[] pages = {
        "Page 1 covers solar energy capacity growth " + UUID.randomUUID(),
        "Page 2 covers battery storage safety " + UUID.randomUUID()
      };
      for (String text : pages) {
        PDPage page = new PDPage();
        pdf.addPage(page);
        try (PDPageContentStream cs = new PDPageContentStream(pdf, page)) {
          cs.beginText();
          cs.setFont(font, 12);
          cs.newLineAtOffset(50, 700);
          cs.showText(text);
          cs.endText();
        }
      }
      pdf.save(out);
      pdfBytes = out.toByteArray();
    }

    MockMultipartFile file =
        new MockMultipartFile("file", "energy-rag.pdf", "application/pdf", pdfBytes);

    DocumentDetailResponse uploaded = documentService.uploadAndProcessPdf(file);
    assertEquals("ready", uploaded.indexingStatus());
    assertTrue(uploaded.textIndexReady());
    assertEquals(2, uploaded.indexedChunks());

    List<DocumentChunk> storedChunks =
        documentChunkRepository.findAllByDocumentIdOrderByChunkIndexAsc(uploaded.id());
    assertEquals(2, storedChunks.size());
    assertNotNull(storedChunks.get(0).getEmbedding());
    assertEquals(DocumentChunk.EMBEDDING_DIMENSIONS, storedChunks.get(0).getEmbedding().length);
    assertEquals(1.0f, storedChunks.get(0).getEmbedding()[0]);
    assertEquals(1.0f, storedChunks.get(1).getEmbedding()[1]);

    float[] solarQuery = new float[DocumentChunk.EMBEDDING_DIMENSIONS];
    solarQuery[0] = 1.0f;
    List<DocumentChunk> matches =
        documentChunkRepository.findTopSimilarChunks(
            uploaded.id(), EmbeddingService.toPgVectorLiteral(solarQuery), 0.75, 5);
    assertFalse(matches.isEmpty());
    assertEquals(1, matches.size());
    assertEquals(1, matches.get(0).getPageNumber());
    assertTrue(matches.get(0).getContent().contains("solar energy"));

    documentService.deleteDocument(uploaded.id());
    assertEquals(0L, documentChunkRepository.countByDocumentId(uploaded.id()));
  }
}
