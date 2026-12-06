package com.neuroquery.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.google.genai.errors.ApiException;
import com.neuroquery.dto.ChatHistoryItem;
import com.neuroquery.dto.ChatMessageResponse;
import com.neuroquery.dto.ChatRequest;
import com.neuroquery.dto.ChatResponse;
import com.neuroquery.dto.RetrievedChunk;
import com.neuroquery.entity.ChatConversation;
import com.neuroquery.entity.ChatMessage;
import com.neuroquery.entity.Document;
import com.neuroquery.entity.User;
import com.neuroquery.exception.DocumentNotReadyException;
import com.neuroquery.exception.RagChatException;
import com.neuroquery.repository.ChatConversationRepository;
import com.neuroquery.repository.ChatMessageRepository;
import com.neuroquery.repository.DocumentRepository;
import com.neuroquery.repository.UserRepository;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.ai.chat.messages.AssistantMessage;
import org.springframework.ai.chat.model.ChatModel;
import org.springframework.ai.chat.model.Generation;
import org.springframework.ai.chat.prompt.Prompt;
import org.springframework.http.HttpStatus;
import tools.jackson.databind.json.JsonMapper;

class RagChatServiceTest {

  private ChatModel chatModel;
  private RetrievalService retrievalService;
  private DocumentRepository documentRepository;
  private UserRepository userRepository;
  private ChatConversationRepository conversationRepository;
  private ChatMessageRepository messageRepository;
  private RagChatService ragChatService;

  private User owner;
  private Document readyDocument;

  @BeforeEach
  void setUp() {
    chatModel = mock(ChatModel.class);
    retrievalService = mock(RetrievalService.class);
    documentRepository = mock(DocumentRepository.class);
    userRepository = mock(UserRepository.class);
    conversationRepository = mock(ChatConversationRepository.class);
    messageRepository = mock(ChatMessageRepository.class);

    ragChatService =
        new RagChatService(
            chatModel,
            JsonMapper.builder().build(),
            retrievalService,
            documentRepository,
            userRepository,
            conversationRepository,
            messageRepository,
            "default@neuroquery.local",
            "gemini-2.5-flash",
            6,
            2,
            0);

    owner = new User();
    owner.setId(UUID.randomUUID());
    owner.setEmail("default@neuroquery.local");

    readyDocument = new Document();
    readyDocument.setId(UUID.randomUUID());
    readyDocument.setUser(owner);
    readyDocument.setName("EcoGrid.pdf");
    readyDocument.setTextIndexReady(true);
    readyDocument.setIndexingStatus("ready");

    when(userRepository.findByEmailIgnoreCase("default@neuroquery.local"))
        .thenReturn(Optional.of(owner));
    when(documentRepository.findByIdAndUserId(readyDocument.getId(), owner.getId()))
        .thenReturn(Optional.of(readyDocument));
    when(conversationRepository.findByDocumentIdAndUserId(readyDocument.getId(), owner.getId()))
        .thenReturn(Optional.empty());
    when(conversationRepository.saveAndFlush(any(ChatConversation.class)))
        .thenAnswer(
            inv -> {
              ChatConversation c = inv.getArgument(0);
              if (c.getId() == null) {
                c.setId(UUID.randomUUID());
              }
              return c;
            });
    when(messageRepository.saveAndFlush(any(ChatMessage.class)))
        .thenAnswer(
            inv -> {
              ChatMessage m = inv.getArgument(0);
              if (m.getId() == null) {
                m.setId(UUID.randomUUID());
              }
              return m;
            });
  }

  @Test
  void answersGroundedInRetrievedChunksFiltersHallucinatedPagesAndPersistsTurn() {
    RetrievedChunk chunk =
        new RetrievedChunk(
            UUID.randomUUID(),
            readyDocument.getId(),
            "EcoGrid.pdf",
            1,
            2,
            "EcoGrid mandates a WUE target of 0.18 liters per kilowatt-hour across tier-4 facilities.",
            0.89);
    when(retrievalService.retrieveRelevantChunks(anyString(), anyList()))
        .thenReturn(List.of(chunk));

    String aiJson =
        """
        {
          "answer": "EcoGrid mandates a WUE target of **0.18 L/kWh** across tier-4 facilities.",
          "pageNumbers": [2, 99],
          "relevantExcerpt": "ignored in favor of server excerpt",
          "isFoundInDocument": true,
          "topic": "Water Efficiency",
          "suggestedFollowUps": ["When are adiabatic cooling systems deployed?"]
        }
        """;
    when(chatModel.call(any(Prompt.class)))
        .thenReturn(
            new org.springframework.ai.chat.model.ChatResponse(
                List.of(new Generation(new AssistantMessage(aiJson)))));

    ChatResponse response =
        ragChatService.askQuestion(
            new ChatRequest(
                readyDocument.getId(),
                null,
                "What is the WUE target?",
                List.of(new ChatHistoryItem("user", "Earlier message"))));

    assertTrue(response.isFoundInDocument());
    assertTrue(response.answer().contains("0.18 L/kWh"));
    // Hallucinated page 99 is stripped; only retrieved page 2 remains
    assertEquals(List.of(2), response.pageNumbers());
    assertTrue(response.relevantExcerpt().contains("WUE target of 0.18"));
    assertEquals("Water Efficiency", response.topic());
    assertEquals(List.of("When are adiabatic cooling systems deployed?"), response.suggestedFollowUps());

    ArgumentCaptor<ChatMessage> msgCaptor = ArgumentCaptor.forClass(ChatMessage.class);
    verify(messageRepository, times(2)).saveAndFlush(msgCaptor.capture());
    assertEquals("user", msgCaptor.getAllValues().get(0).getRole());
    assertEquals("assistant", msgCaptor.getAllValues().get(1).getRole());
    assertEquals(List.of(2), msgCaptor.getAllValues().get(1).getPageNumbers());
  }

  @Test
  void returnsOutOfScopeWithoutCallingChatModelWhenNoChunksMatch() {
    when(retrievalService.retrieveRelevantChunks(anyString(), anyList())).thenReturn(List.of());

    ChatResponse response =
        ragChatService.askQuestion(
            new ChatRequest(readyDocument.getId(), null, "What is the moon's radius?", List.of()));

    assertFalse(response.isFoundInDocument());
    assertEquals("I couldn't find this information in the PDF.", response.answer());
    assertTrue(response.pageNumbers().isEmpty());
    assertEquals("Out of Scope", response.topic());
    verifyNoInteractions(chatModel);
    verify(messageRepository, times(2)).saveAndFlush(any(ChatMessage.class));
  }

  @Test
  void rejectsQueryWith409WhenDocumentTextIndexIsNotReady() {
    readyDocument.setTextIndexReady(false);
    readyDocument.setIndexingStatus("extracted");

    DocumentNotReadyException ex =
        assertThrows(
            DocumentNotReadyException.class,
            () ->
                ragChatService.askQuestion(
                    new ChatRequest(readyDocument.getId(), null, "Summary?", List.of())));
    assertEquals("extracted", ex.getIndexingStatus());
    verifyNoInteractions(retrievalService, chatModel);
  }

  @Test
  void failsSafelyWith503WhenChatModelIsMissingAndChunksExist() {
    RagChatService noKeyService =
        new RagChatService(
            null,
            JsonMapper.builder().build(),
            retrievalService,
            documentRepository,
            userRepository,
            conversationRepository,
            messageRepository,
            "default@neuroquery.local",
            "gemini-2.5-flash",
            6,
            2,
            0);

    when(retrievalService.retrieveRelevantChunks(anyString(), anyList()))
        .thenReturn(
            List.of(
                new RetrievedChunk(
                    UUID.randomUUID(), readyDocument.getId(), "EcoGrid.pdf", 1, 1, "Text", 0.8)));

    RagChatException ex =
        assertThrows(
            RagChatException.class,
            () ->
                noKeyService.askQuestion(
                    new ChatRequest(readyDocument.getId(), null, "Question?", List.of())));
    assertEquals(HttpStatus.SERVICE_UNAVAILABLE, ex.getStatus());
    assertTrue(ex.getMessage().contains("GEMINI_API_KEY"));
  }

  @Test
  void retriesRateLimitAndReturns429WhenExhausted() {
    when(retrievalService.retrieveRelevantChunks(anyString(), anyList()))
        .thenReturn(
            List.of(
                new RetrievedChunk(
                    UUID.randomUUID(), readyDocument.getId(), "EcoGrid.pdf", 1, 1, "Text", 0.8)));
    when(chatModel.call(any(Prompt.class)))
        .thenThrow(new ApiException(429, "RESOURCE_EXHAUSTED", "quota"));

    RagChatException ex =
        assertThrows(
            RagChatException.class,
            () ->
                ragChatService.askQuestion(
                    new ChatRequest(readyDocument.getId(), null, "Question?", List.of())));
    assertEquals(HttpStatus.TOO_MANY_REQUESTS, ex.getStatus());
    verify(chatModel, times(2)).call(any(Prompt.class));
  }

  @Test
  void loadsAndClearsChatHistory() {
    ChatConversation conv = new ChatConversation();
    conv.setId(UUID.randomUUID());
    conv.setDocument(readyDocument);
    conv.setUser(owner);

    ChatMessage m1 = new ChatMessage();
    m1.setId(UUID.randomUUID());
    m1.setRole("user");
    m1.setContent("Hi");
    m1.setCreatedAt(Instant.now());
    conv.addMessage(m1);

    when(conversationRepository.findByDocumentIdAndUserId(readyDocument.getId(), owner.getId()))
        .thenReturn(Optional.of(conv));
    when(messageRepository.findAllByConversationIdOrderByCreatedAtAsc(conv.getId()))
        .thenReturn(List.of(m1));

    List<ChatMessageResponse> history = ragChatService.getChatHistory(readyDocument.getId());
    assertEquals(1, history.size());
    assertEquals("Hi", history.get(0).text());

    ragChatService.clearChatHistory(readyDocument.getId());
    assertTrue(conv.getMessages().isEmpty());
    verify(conversationRepository).flush();
  }
}
