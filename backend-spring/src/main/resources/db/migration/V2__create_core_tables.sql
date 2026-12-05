-- ============================================================================
-- NeuroQuery Core PostgreSQL + pgvector Schema
-- Preserves 3072-dimensional Gemini (gemini-embedding-001) embeddings.
-- ============================================================================

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email VARCHAR(255) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  full_name VARCHAR(150),
  role VARCHAR(50) NOT NULL DEFAULT 'USER',
  enabled BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_users_email UNIQUE (email)
);

CREATE TABLE IF NOT EXISTS documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name VARCHAR(500) NOT NULL,
  storage_path VARCHAR(1000),
  content_type VARCHAR(100) NOT NULL DEFAULT 'application/pdf',
  size_bytes BIGINT NOT NULL DEFAULT 0,
  page_count INT NOT NULL DEFAULT 0,
  summary TEXT DEFAULT '',
  suggested_questions JSONB NOT NULL DEFAULT '[]'::jsonb,
  content_hash VARCHAR(64),
  indexing_status VARCHAR(32) NOT NULL DEFAULT 'queued',
  text_index_ready BOOLEAN NOT NULL DEFAULT false,
  visual_index_ready BOOLEAN NOT NULL DEFAULT false,
  visual_index_status VARCHAR(32) NOT NULL DEFAULT 'queued',
  indexed_chunks INT NOT NULL DEFAULT 0,
  indexing_error TEXT,
  visual_index_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_documents_user_content_hash UNIQUE (user_id, content_hash)
);

CREATE INDEX IF NOT EXISTS idx_documents_user_id ON documents(user_id);
CREATE INDEX IF NOT EXISTS idx_documents_content_hash ON documents(content_hash);
CREATE INDEX IF NOT EXISTS idx_documents_indexing_status ON documents(indexing_status);

-- 3072 dimensions matches Gemini gemini-embedding-001 default output.
-- Standard pgvector HNSW/IVFFlat indexes on `vector` cap at 2000 dimensions;
-- we retain vector(3072) storage and create a halfvec(3072) HNSW expression index
-- (supported up to 4000 dimensions in pgvector >= 0.7.0).
CREATE TABLE IF NOT EXISTS document_chunks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id UUID NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  chunk_index INT NOT NULL,
  page_number INT NOT NULL,
  content TEXT NOT NULL,
  embedding vector(3072),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_document_chunks_doc_index UNIQUE (document_id, chunk_index)
);

CREATE INDEX IF NOT EXISTS idx_document_chunks_document_id ON document_chunks(document_id);
CREATE INDEX IF NOT EXISTS idx_document_chunks_page ON document_chunks(document_id, page_number);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_type WHERE typname = 'halfvec') THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_document_chunks_embedding_hnsw ON document_chunks USING hnsw ((embedding::halfvec(3072)) halfvec_cosine_ops)';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS chat_conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id UUID NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title VARCHAR(255),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_chat_conversations_doc_user UNIQUE (document_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_chat_conversations_document_id ON chat_conversations(document_id);
CREATE INDEX IF NOT EXISTS idx_chat_conversations_user_id ON chat_conversations(user_id);

CREATE TABLE IF NOT EXISTS chat_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
  role VARCHAR(16) NOT NULL CHECK (role IN ('user', 'assistant')),
  content TEXT NOT NULL,
  page_numbers JSONB NOT NULL DEFAULT '[]'::jsonb,
  relevant_excerpt TEXT DEFAULT '',
  found_in_document BOOLEAN NOT NULL DEFAULT true,
  topic VARCHAR(255) DEFAULT '',
  suggested_follow_ups JSONB NOT NULL DEFAULT '[]'::jsonb,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_chat_messages_conversation_id ON chat_messages(conversation_id);
CREATE INDEX IF NOT EXISTS idx_chat_messages_created_at ON chat_messages(conversation_id, created_at);
