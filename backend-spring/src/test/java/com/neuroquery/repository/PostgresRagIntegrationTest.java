package com.neuroquery.repository;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.when;

import com.neuroquery.dto.ChatMessageResponse;
import com.neuroquery.dto.ChatRequest;
import com.neuroquery.dto.ChatResponse;
import com.neuroquery.dto.DocumentDetailResponse;
import com.neuroquery.dto.RetrievedChunk;
import com.neuroquery.entity.DocumentChunk;
import com.neuroquery.service.DocumentService;
import com.neuroquery.service.RagChatService;
import com.neuroquery.service.RetrievalService;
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
import org.springframework.ai.chat.messages.AssistantMessage;
import org.springframework.ai.chat.model.ChatModel;
import org.springframework.ai.chat.model.Generation;
import org.springframework.ai.chat.prompt.Prompt;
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
class PostgresRagIntegrationTest {

  @MockitoBean private EmbeddingModel embeddingModel;

  @MockitoBean private ChatModel chatModel;

  @Autowired private DocumentService documentService;

  @Autowired private RetrievalService retrievalService;

  @Autowired private RagChatService ragChatService;

  @Test
  void executesFullPgvectorRetrievalGroundedQaAndChatHistoryPersistence() throws IOException {
    when(embeddingModel.call(any(EmbeddingRequest.class)))
        .thenAnswer(
            invocation -> {
              EmbeddingRequest request = invocation.getArgument(0);
              List<Embedding> results = new ArrayList<>();
              for (int i = 0; i < request.getInstructions().size(); i++) {
                String text = request.getInstructions().get(i).toLowerCase();
                float[] vec = new float[DocumentChunk.EMBEDDING_DIMENSIONS];
                if (text.contains("water") || text.contains("wue")) {
                  vec[0] = 1.0f;
                } else if (text.contains("battery") || text.contains("bess")) {
                  vec[1] = 1.0f;
                } else {
                  vec[2] = 1.0f;
                }
                results.add(new Embedding(vec, i));
              }
              return new EmbeddingResponse(results);
            });

    when(chatModel.call(any(Prompt.class)))
        .thenReturn(
            new org.springframework.ai.chat.model.ChatResponse(
                List.of(
                    new Generation(
                        new AssistantMessage(
                            """
                            {
                              "answer": "The mandated Water Usage Effectiveness (WUE) target is 0.18 L/kWh.",
                              "pageNumbers": [1],
                              "relevantExcerpt": "EcoGrid mandates a strict WUE target of 0.18 liters per kilowatt-hour.",
                              "isFoundInDocument": true,
                              "topic": "Data Center Cooling",
                              "suggestedFollowUps": ["What about battery storage?"]
                            }
                            """)))));

    byte[] pdfBytes;
    try (PDDocument pdf = new PDDocument();
        ByteArrayOutputStream out = new ByteArrayOutputStream()) {
      PDType1Font font = new PDType1Font(Standard14Fonts.FontName.HELVETICA);
      String[] pages = {
        "Page 1: EcoGrid mandates a strict WUE target of 0.18 liters per kilowatt-hour " + UUID.randomUUID(),
        "Page 2: Grid-scale battery energy storage systems (BESS) deployment plan " + UUID.randomUUID()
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
        new MockMultipartFile("file", "rag-integration.pdf", "application/pdf", pdfBytes);
    DocumentDetailResponse uploaded = documentService.uploadAndProcessPdf(file);
    assertEquals("ready", uploaded.indexingStatus());
    assertTrue(uploaded.textIndexReady());

    List<RetrievedChunk> hits =
        retrievalService.retrieveRelevantChunks("What is the WUE water target?", uploaded.id());
    assertEquals(1, hits.size());
    assertEquals(1, hits.get(0).pageNumber());
    assertEquals("rag-integration.pdf", hits.get(0).documentName());
    assertTrue(hits.get(0).similarity() >= 0.99);

    ChatResponse answer =
        ragChatService.askQuestion(
            new ChatRequest(uploaded.id(), null, "What is the WUE water target?", List.of()));
    assertTrue(answer.isFoundInDocument());
    assertEquals(List.of(1), answer.pageNumbers());
    assertTrue(answer.answer().contains("0.18"));
    assertTrue(answer.relevantExcerpt().contains("0.18"));

    ChatResponse outOfScope =
        ragChatService.askQuestion(
            new ChatRequest(uploaded.id(), null, "What is the price of coffee?", List.of()));
    assertFalse(outOfScope.isFoundInDocument());
    assertTrue(outOfScope.pageNumbers().isEmpty());

    List<ChatMessageResponse> history = ragChatService.getChatHistory(uploaded.id());
    assertEquals(4, history.size());
    assertEquals("user", history.get(0).role());
    assertEquals("assistant", history.get(1).role());
    assertEquals("user", history.get(2).role());
    assertEquals("assistant", history.get(3).role());

    ragChatService.clearChatHistory(uploaded.id());
    assertTrue(ragChatService.getChatHistory(uploaded.id()).isEmpty());

    documentService.deleteDocument(uploaded.id());
  }
}
