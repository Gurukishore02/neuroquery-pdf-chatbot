package com.neuroquery.repository;

import com.neuroquery.entity.ChatMessage;
import java.util.List;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;

public interface ChatMessageRepository extends JpaRepository<ChatMessage, UUID> {

  List<ChatMessage> findAllByConversationIdOrderByCreatedAtAsc(UUID conversationId);

  @Modifying
  void deleteAllByConversationId(UUID conversationId);
}
