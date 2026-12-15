package com.neuroquery.entity;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

class EntityValidationTest {

  @Test
  void documentChunkEnforces3072EmbeddingDimensions() {
    assertEquals(3072, DocumentChunk.EMBEDDING_DIMENSIONS);

    DocumentChunk chunk = new DocumentChunk();
    assertDoesNotThrow(() -> chunk.setEmbedding(new float[3072]));
    assertEquals(3072, chunk.getEmbedding().length);

    IllegalArgumentException error =
        assertThrows(IllegalArgumentException.class, () -> chunk.setEmbedding(new float[768]));
    assertTrue(error.getMessage().contains("3072"));
  }

  @Test
  void chatMessageValidatesAllowedRolesOnPersist() {
    ChatMessage valid = new ChatMessage();
    valid.setRole("user");
    valid.setContent("Hello");
    assertDoesNotThrow(valid::onCreate);

    ChatMessage invalid = new ChatMessage();
    invalid.setRole("system");
    invalid.setContent("Invalid");
    assertThrows(IllegalArgumentException.class, invalid::onCreate);
  }

  @Test
  void entityDefaultsAreInitializedCleanly() {
    User user = new User();
    assertEquals("USER", user.getRole());
    assertTrue(user.isEnabled());

    Document document = new Document();
    assertEquals("application/pdf", document.getContentType());
    assertEquals("queued", document.getIndexingStatus());
    assertEquals("queued", document.getVisualIndexStatus());
  }

  @Test
  void entitiesStripNullCharactersOnCreateAndUpdateWhilePreservingUnicode() {
    User user = new User();
    user.setEmail("user\u0000@neuroquery.local");
    user.setFullName("Ada\u0000 Lovelace €");
    user.setRole("USER\u0000");
    user.onCreate();
    assertEquals("user@neuroquery.local", user.getEmail());
    assertEquals("Ada Lovelace €", user.getFullName());
    assertEquals("USER", user.getRole());

    Document document = new Document();
    document.setName("spec\u0000-café.pdf");
    document.setSummary("Summary\u0000 with 日本語 €");
    document.setSuggestedQuestions(List.of("Question\u0000 1?", "\u0000", "Question 2 café?"));
    document.setIndexingError("Indexing\u0000 warning");
    document.setVisualIndexError("Visual\u0000 warning");
    document.onCreate();
    assertEquals("spec-café.pdf", document.getName());
    assertEquals("Summary with 日本語 €", document.getSummary());
    assertEquals(List.of("Question 1?", "Question 2 café?"), document.getSuggestedQuestions());
    assertEquals("Indexing warning", document.getIndexingError());
    assertEquals("Visual warning", document.getVisualIndexError());

    document.setSummary("Updated\u0000 summary");
    document.onUpdate();
    assertEquals("Updated summary", document.getSummary());

    DocumentChunk chunk = new DocumentChunk();
    chunk.setContent("Chunk\u0000 text 🚀");
    chunk.setMetadata(Map.of("note", "Page\u0000 note"));
    chunk.onCreate();
    assertEquals("Chunk text 🚀", chunk.getContent());
    assertEquals("Page note", chunk.getMetadata().get("note"));

    ChatConversation conversation = new ChatConversation();
    conversation.setTitle("Chat\u0000 title café");
    conversation.onCreate();
    assertEquals("Chat title café", conversation.getTitle());

    ChatMessage message = new ChatMessage();
    message.setRole("assistant");
    message.setContent("Answer\u0000 café");
    message.setRelevantExcerpt("Excerpt\u0000 €");
    message.setTopic("Topic\u0000");
    message.setSuggestedFollowUps(List.of("Follow-up\u0000?", "\u0000 "));
    message.onCreate();
    assertEquals("Answer café", message.getContent());
    assertEquals("Excerpt €", message.getRelevantExcerpt());
    assertEquals("Topic", message.getTopic());
    assertEquals(List.of("Follow-up?"), message.getSuggestedFollowUps());
    assertFalse(message.getContent().contains("\u0000"));
  }
}
