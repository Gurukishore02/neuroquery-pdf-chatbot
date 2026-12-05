package com.neuroquery.entity;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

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
}
