package com.neuroquery.entity;

import com.neuroquery.util.TextSanitizer;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.FetchType;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.JoinColumn;
import jakarta.persistence.ManyToOne;
import jakarta.persistence.PrePersist;
import jakarta.persistence.PreUpdate;
import jakarta.persistence.Table;
import jakarta.persistence.UniqueConstraint;
import java.time.Instant;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import org.hibernate.annotations.Array;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

@Entity
@Table(
    name = "document_chunks",
    uniqueConstraints = {
      @UniqueConstraint(
          name = "uq_document_chunks_doc_index",
          columnNames = {"document_id", "chunk_index"})
    })
public class DocumentChunk {

  /**
   * Matches Gemini gemini-embedding-001 default output dimension used by existing NeuroQuery.
   */
  public static final int EMBEDDING_DIMENSIONS = 3072;

  @Id
  @GeneratedValue(strategy = GenerationType.UUID)
  private UUID id;

  @ManyToOne(fetch = FetchType.LAZY, optional = false)
  @JoinColumn(name = "document_id", nullable = false)
  private Document document;

  @Column(name = "chunk_index", nullable = false)
  private int chunkIndex;

  @Column(name = "page_number", nullable = false)
  private int pageNumber;

  @Column(name = "content", nullable = false, columnDefinition = "TEXT")
  private String content;

  @JdbcTypeCode(SqlTypes.VECTOR)
  @Array(length = EMBEDDING_DIMENSIONS)
  @Column(name = "embedding", columnDefinition = "vector(3072)")
  private float[] embedding;

  @JdbcTypeCode(SqlTypes.JSON)
  @Column(name = "metadata", columnDefinition = "jsonb", nullable = false)
  private Map<String, Object> metadata = new HashMap<>();

  @Column(name = "created_at", nullable = false, updatable = false)
  private Instant createdAt;

  @PrePersist
  void onCreate() {
    if (createdAt == null) {
      createdAt = Instant.now();
    }
    if (metadata == null) {
      metadata = new HashMap<>();
    }
    sanitizeTextFields();
    validateEmbeddingDimensions();
  }

  @PreUpdate
  void onUpdate() {
    sanitizeTextFields();
    validateEmbeddingDimensions();
  }

  private void sanitizeTextFields() {
    content = TextSanitizer.stripNullChars(content);
    metadata = TextSanitizer.sanitizeMetadata(metadata);
  }

  private void validateEmbeddingDimensions() {
    if (embedding != null && embedding.length != EMBEDDING_DIMENSIONS) {
      throw new IllegalArgumentException(
          "DocumentChunk embedding must have " + EMBEDDING_DIMENSIONS + " dimensions, got " + embedding.length);
    }
  }

  public UUID getId() {
    return id;
  }

  public void setId(UUID id) {
    this.id = id;
  }

  public Document getDocument() {
    return document;
  }

  public void setDocument(Document document) {
    this.document = document;
  }

  public int getChunkIndex() {
    return chunkIndex;
  }

  public void setChunkIndex(int chunkIndex) {
    this.chunkIndex = chunkIndex;
  }

  public int getPageNumber() {
    return pageNumber;
  }

  public void setPageNumber(int pageNumber) {
    this.pageNumber = pageNumber;
  }

  public String getContent() {
    return content;
  }

  public void setContent(String content) {
    this.content = content;
  }

  public float[] getEmbedding() {
    return embedding;
  }

  public void setEmbedding(float[] embedding) {
    if (embedding != null && embedding.length != EMBEDDING_DIMENSIONS) {
      throw new IllegalArgumentException(
          "DocumentChunk embedding must have " + EMBEDDING_DIMENSIONS + " dimensions, got " + embedding.length);
    }
    this.embedding = embedding;
  }

  public Map<String, Object> getMetadata() {
    return metadata;
  }

  public void setMetadata(Map<String, Object> metadata) {
    this.metadata = metadata;
  }

  public Instant getCreatedAt() {
    return createdAt;
  }

  public void setCreatedAt(Instant createdAt) {
    this.createdAt = createdAt;
  }
}
