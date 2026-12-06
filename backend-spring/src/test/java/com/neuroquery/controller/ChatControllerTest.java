package com.neuroquery.controller;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doNothing;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.neuroquery.config.SecurityConfig;
import com.neuroquery.dto.ChatMessageResponse;
import com.neuroquery.dto.ChatResponse;
import com.neuroquery.exception.DocumentNotReadyException;
import com.neuroquery.exception.RagChatException;
import com.neuroquery.service.RagChatService;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

@WebMvcTest(ChatController.class)
@Import(SecurityConfig.class)
class ChatControllerTest {

  @Autowired private MockMvc mockMvc;

  @MockitoBean private RagChatService ragChatService;

  @Test
  void chatHistoryAndClearEndpointsMatchFrontendContract() throws Exception {
    UUID docId = UUID.randomUUID();
    UUID msgId = UUID.randomUUID();

    ChatResponse chatResponse =
        new ChatResponse(
            "Solar capacity increased by 24.5 GW.",
            List.of(1),
            "Total solar photovoltaic installations accounted for 24.5 GW.",
            true,
            "Solar Capacity",
            List.of("What about wind power?"),
            List.of());

    when(ragChatService.askQuestion(any())).thenReturn(chatResponse);
    when(ragChatService.getChatHistory(docId))
        .thenReturn(
            List.of(
                new ChatMessageResponse(
                    msgId,
                    "assistant",
                    "Solar capacity increased by 24.5 GW.",
                    List.of(1),
                    "Total solar photovoltaic installations accounted for 24.5 GW.",
                    true,
                    "Solar Capacity",
                    List.of("What about wind power?"),
                    List.of(),
                    1700000000000L)));
    doNothing().when(ragChatService).clearChatHistory(docId);

    String payload =
        """
        {
          "documentId": "%s",
          "question": "What was the solar capacity added?",
          "history": []
        }
        """
            .formatted(docId);

    mockMvc
        .perform(post("/api/chat").contentType(MediaType.APPLICATION_JSON).content(payload))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.answer").value("Solar capacity increased by 24.5 GW."))
        .andExpect(jsonPath("$.pageNumbers[0]").value(1))
        .andExpect(jsonPath("$.isFoundInDocument").value(true))
        .andExpect(jsonPath("$.topic").value("Solar Capacity"));

    mockMvc
        .perform(get("/api/documents/{id}/chat", docId))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.messages[0].id").value(msgId.toString()))
        .andExpect(jsonPath("$.messages[0].isFoundInDocument").value(true));

    mockMvc
        .perform(delete("/api/documents/{id}/chat", docId))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.success").value(true));
  }

  @Test
  void returns409WhenDocumentNotReadyAnd503WhenChatKeyMissing() throws Exception {
    UUID docId = UUID.randomUUID();
    when(ragChatService.askQuestion(any()))
        .thenThrow(new DocumentNotReadyException("Preparing document...", "processing"))
        .thenThrow(
            new RagChatException(
                "Gemini chat service is unavailable because GEMINI_API_KEY is not configured.",
                HttpStatus.SERVICE_UNAVAILABLE));

    String payload =
        """
        {
          "documentId": "%s",
          "question": "Question?"
        }
        """
            .formatted(docId);

    mockMvc
        .perform(post("/api/chat").contentType(MediaType.APPLICATION_JSON).content(payload))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.status").value(409));

    mockMvc
        .perform(post("/api/chat").contentType(MediaType.APPLICATION_JSON).content(payload))
        .andExpect(status().isServiceUnavailable())
        .andExpect(jsonPath("$.status").value(503));
  }
}
