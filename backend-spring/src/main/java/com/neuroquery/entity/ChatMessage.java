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
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

@Entity
@Table(name = "chat_messages")
public class ChatMessage {

  @Id
  @GeneratedValue(strategy = GenerationType.UUID)
  private UUID id;

  @ManyToOne(fetch = FetchType.LAZY, optional = false)
  @JoinColumn(name = "conversation_id", nullable = false)
  private ChatConversation conversation;

  @Column(name = "role", nullable = false, length = 16)
  private String role;

  @Column(name = "content", nullable = false, columnDefinition = "TEXT")
  private String content;

  @JdbcTypeCode(SqlTypes.JSON)
  @Column(name = "page_numbers", columnDefinition = "jsonb", nullable = false)
  private List<Integer> pageNumbers = new ArrayList<>();

  @Column(name = "relevant_excerpt", columnDefinition = "TEXT")
  private String relevantExcerpt = "";

  @Column(name = "found_in_document", nullable = false)
  private boolean foundInDocument = true;

  @Column(name = "topic", length = 255)
  private String topic = "";

  @JdbcTypeCode(SqlTypes.JSON)
  @Column(name = "suggested_follow_ups", columnDefinition = "jsonb", nullable = false)
  private List<String> suggestedFollowUps = new ArrayList<>();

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
    if (pageNumbers == null) {
      pageNumbers = new ArrayList<>();
    }
    if (suggestedFollowUps == null) {
      suggestedFollowUps = new ArrayList<>();
    }
    if (metadata == null) {
      metadata = new HashMap<>();
    }
    sanitizeTextFields();
    if (!"user".equals(role) && !"assistant".equals(role)) {
      throw new IllegalArgumentException("ChatMessage role must be 'user' or 'assistant', got: " + role);
    }
  }

  @PreUpdate
  void onUpdate() {
    sanitizeTextFields();
  }

  private void sanitizeTextFields() {
    content = TextSanitizer.stripNullChars(content);
    relevantExcerpt = TextSanitizer.stripNullCharsOrEmpty(relevantExcerpt);
    topic = TextSanitizer.stripNullCharsOrEmpty(topic);
    if (suggestedFollowUps != null) {
      suggestedFollowUps = new ArrayList<>(TextSanitizer.sanitizeList(suggestedFollowUps));
    }
    metadata = TextSanitizer.sanitizeMetadata(metadata);
  }

  public UUID getId() {
    return id;
  }

  public void setId(UUID id) {
    this.id = id;
  }

  public ChatConversation getConversation() {
    return conversation;
  }

  public void setConversation(ChatConversation conversation) {
    this.conversation = conversation;
  }

  public String getRole() {
    return role;
  }

  public void setRole(String role) {
    this.role = role;
  }

  public String getContent() {
    return content;
  }

  public void setContent(String content) {
    this.content = content;
  }

  public List<Integer> getPageNumbers() {
    return pageNumbers;
  }

  public void setPageNumbers(List<Integer> pageNumbers) {
    this.pageNumbers = pageNumbers;
  }

  public String getRelevantExcerpt() {
    return relevantExcerpt;
  }

  public void setRelevantExcerpt(String relevantExcerpt) {
    this.relevantExcerpt = relevantExcerpt;
  }

  public boolean isFoundInDocument() {
    return foundInDocument;
  }

  public void setFoundInDocument(boolean foundInDocument) {
    this.foundInDocument = foundInDocument;
  }

  public String getTopic() {
    return topic;
  }

  public void setTopic(String topic) {
    this.topic = topic;
  }

  public List<String> getSuggestedFollowUps() {
    return suggestedFollowUps;
  }

  public void setSuggestedFollowUps(List<String> suggestedFollowUps) {
    this.suggestedFollowUps = suggestedFollowUps;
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
