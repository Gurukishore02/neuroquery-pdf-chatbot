package com.neuroquery.repository;

import com.neuroquery.entity.Document;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;

public interface DocumentRepository extends JpaRepository<Document, UUID> {

  List<Document> findAllByUserIdOrderByCreatedAtDesc(UUID userId);

  Optional<Document> findByIdAndUserId(UUID id, UUID userId);

  Optional<Document> findByUserIdAndContentHash(UUID userId, String contentHash);
}
