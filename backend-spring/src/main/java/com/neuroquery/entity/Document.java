package com.neuroquery.entity;

import com.neuroquery.util.TextSanitizer;
import jakarta.persistence.CascadeType;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.FetchType;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.JoinColumn;
import jakarta.persistence.ManyToOne;
import jakarta.persistence.OneToMany;
import jakarta.persistence.PrePersist;
import jakarta.persistence.PreUpdate;
import jakarta.persistence.Table;
import jakarta.persistence.UniqueConstraint;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

@Entity
@Table(
    name = "documents",
    uniqueConstraints = {
      @UniqueConstraint(
          name = "uq_documents_user_content_hash",
          columnNames = {"user_id", "content_hash"})
    })
public class Document {

  @Id
  @GeneratedValue(strategy = GenerationType.UUID)
  private UUID id;

  @ManyToOne(fetch = FetchType.LAZY, optional = false)
  @JoinColumn(name = "user_id", nullable = false)
  private User user;

  @Column(name = "name", nullable = false, length = 500)
  private String name;

  @Column(name = "storage_path", length = 1000)
  private String storagePath;

  @Column(name = "content_type", nullable = false, length = 100)
  private String contentType = "application/pdf";

  @Column(name = "size_bytes", nullable = false)
  private long sizeBytes;

  @Column(name = "page_count", nullable = false)
  private int pageCount;

  @Column(name = "summary", columnDefinition = "TEXT")
  private String summary = "";

  @JdbcTypeCode(SqlTypes.JSON)
  @Column(name = "suggested_questions", columnDefinition = "jsonb", nullable = false)
  private List<String> suggestedQuestions = new ArrayList<>();

  @Column(name = "content_hash", length = 64)
  private String contentHash;

  @Column(name = "indexing_status", nullable = false, length = 32)
  private String indexingStatus = "queued";

  @Column(name = "text_index_ready", nullable = false)
  private boolean textIndexReady = false;

  @Column(name = "visual_index_ready", nullable = false)
  private boolean visualIndexReady = false;

  @Column(name = "visual_index_status", nullable = false, length = 32)
  private String visualIndexStatus = "queued";

  @Column(name = "indexed_chunks", nullable = false)
  private int indexedChunks = 0;

  @Column(name = "ocr_required", nullable = false)
  private boolean ocrRequired = false;

  @Column(name = "indexing_error", columnDefinition = "TEXT")
  private String indexingError;

  @Column(name = "visual_index_error", columnDefinition = "TEXT")
  private String visualIndexError;

  @Column(name = "created_at", nullable = false, updatable = false)
  private Instant createdAt;

  @Column(name = "updated_at", nullable = false)
  private Instant updatedAt;

  @OneToMany(mappedBy = "document", cascade = CascadeType.ALL, orphanRemoval = true)
  private List<DocumentChunk> chunks = new ArrayList<>();

  @OneToMany(mappedBy = "document", cascade = CascadeType.ALL, orphanRemoval = true)
  private List<ChatConversation> conversations = new ArrayList<>();

  @PrePersist
  void onCreate() {
    Instant now = Instant.now();
    if (createdAt == null) {
      createdAt = now;
    }
    if (suggestedQuestions == null) {
      suggestedQuestions = new ArrayList<>();
    }
    sanitizeTextFields();
    updatedAt = now;
  }

  @PreUpdate
  void onUpdate() {
    sanitizeTextFields();
    updatedAt = Instant.now();
  }

  private void sanitizeTextFields() {
    name = TextSanitizer.stripNullChars(name);
    summary = TextSanitizer.stripNullCharsOrEmpty(summary);
    indexingError = TextSanitizer.stripNullChars(indexingError);
    visualIndexError = TextSanitizer.stripNullChars(visualIndexError);
    if (suggestedQuestions != null) {
      suggestedQuestions = new ArrayList<>(TextSanitizer.sanitizeList(suggestedQuestions));
    }
  }

  public UUID getId() {
    return id;
  }

  public void setId(UUID id) {
    this.id = id;
  }

  public User getUser() {
    return user;
  }

  public void setUser(User user) {
    this.user = user;
  }

  public String getName() {
    return name;
  }

  public void setName(String name) {
    this.name = name;
  }

  public String getStoragePath() {
    return storagePath;
  }

  public void setStoragePath(String storagePath) {
    this.storagePath = storagePath;
  }

  public String getContentType() {
    return contentType;
  }

  public void setContentType(String contentType) {
    this.contentType = contentType;
  }

  public long getSizeBytes() {
    return sizeBytes;
  }

  public void setSizeBytes(long sizeBytes) {
    this.sizeBytes = sizeBytes;
  }

  public int getPageCount() {
    return pageCount;
  }

  public void setPageCount(int pageCount) {
    this.pageCount = pageCount;
  }

  public String getSummary() {
    return summary;
  }

  public void setSummary(String summary) {
    this.summary = summary;
  }

  public List<String> getSuggestedQuestions() {
    return suggestedQuestions;
  }

  public void setSuggestedQuestions(List<String> suggestedQuestions) {
    this.suggestedQuestions = suggestedQuestions;
  }

  public String getContentHash() {
    return contentHash;
  }

  public void setContentHash(String contentHash) {
    this.contentHash = contentHash;
  }

  public String getIndexingStatus() {
    return indexingStatus;
  }

  public void setIndexingStatus(String indexingStatus) {
    this.indexingStatus = indexingStatus;
  }

  public boolean isTextIndexReady() {
    return textIndexReady;
  }

  public void setTextIndexReady(boolean textIndexReady) {
    this.textIndexReady = textIndexReady;
  }

  public boolean isVisualIndexReady() {
    return visualIndexReady;
  }

  public void setVisualIndexReady(boolean visualIndexReady) {
    this.visualIndexReady = visualIndexReady;
  }

  public String getVisualIndexStatus() {
    return visualIndexStatus;
  }

  public void setVisualIndexStatus(String visualIndexStatus) {
    this.visualIndexStatus = visualIndexStatus;
  }

  public int getIndexedChunks() {
    return indexedChunks;
  }

  public void setIndexedChunks(int indexedChunks) {
    this.indexedChunks = indexedChunks;
  }

  public boolean isOcrRequired() {
    return ocrRequired;
  }

  public void setOcrRequired(boolean ocrRequired) {
    this.ocrRequired = ocrRequired;
  }

  public String getIndexingError() {
    return indexingError;
  }

  public void setIndexingError(String indexingError) {
    this.indexingError = indexingError;
  }

  public String getVisualIndexError() {
    return visualIndexError;
  }

  public void setVisualIndexError(String visualIndexError) {
    this.visualIndexError = visualIndexError;
  }

  public Instant getCreatedAt() {
    return createdAt;
  }

  public void setCreatedAt(Instant createdAt) {
    this.createdAt = createdAt;
  }

  public Instant getUpdatedAt() {
    return updatedAt;
  }

  public void setUpdatedAt(Instant updatedAt) {
    this.updatedAt = updatedAt;
  }

  public void addChunk(DocumentChunk chunk) {
    chunks.add(chunk);
    chunk.setDocument(this);
  }

  public void removeChunk(DocumentChunk chunk) {
    chunks.remove(chunk);
    chunk.setDocument(null);
  }

  public List<DocumentChunk> getChunks() {
    return chunks;
  }

  public void setChunks(List<DocumentChunk> chunks) {
    this.chunks = chunks;
  }

  public void addConversation(ChatConversation conversation) {
    conversations.add(conversation);
    conversation.setDocument(this);
  }

  public void removeConversation(ChatConversation conversation) {
    conversations.remove(conversation);
    conversation.setDocument(null);
  }

  public List<ChatConversation> getConversations() {
    return conversations;
  }

  public void setConversations(List<ChatConversation> conversations) {
    this.conversations = conversations;
  }
}
