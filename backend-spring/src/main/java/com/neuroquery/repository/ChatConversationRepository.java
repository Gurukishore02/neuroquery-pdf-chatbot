package com.neuroquery.repository;

import com.neuroquery.entity.ChatConversation;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;

public interface ChatConversationRepository extends JpaRepository<ChatConversation, UUID> {

  Optional<ChatConversation> findByDocumentIdAndUserId(UUID documentId, UUID userId);
}
