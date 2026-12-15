package com.neuroquery.controller;

import com.neuroquery.dto.ChatHistoryResponse;
import com.neuroquery.dto.ChatRequest;
import com.neuroquery.dto.ChatResponse;
import com.neuroquery.dto.ClearChatResponse;
import com.neuroquery.service.RagChatService;
import java.util.UUID;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * REST endpoints for RAG question answering and per-document chat history.
 */
@RestController
@RequestMapping("/api")
public class ChatController {

  private final RagChatService ragChatService;

  public ChatController(RagChatService ragChatService) {
    this.ragChatService = ragChatService;
  }

  @PostMapping("/chat")
  public ResponseEntity<ChatResponse> chat(@RequestBody ChatRequest request) {
    return ResponseEntity.ok(ragChatService.askQuestion(request));
  }

  @GetMapping("/documents/{id}/chat")
  public ResponseEntity<ChatHistoryResponse> getChatHistory(@PathVariable("id") UUID id) {
    return ResponseEntity.ok(new ChatHistoryResponse(ragChatService.getChatHistory(id)));
  }

  @DeleteMapping("/documents/{id}/chat")
  public ResponseEntity<ClearChatResponse> clearChatHistory(@PathVariable("id") UUID id) {
    ragChatService.clearChatHistory(id);
    return ResponseEntity.ok(new ClearChatResponse(true));
  }
}
