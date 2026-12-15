package com.neuroquery.controller;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.neuroquery.config.SecurityConfig;
import com.neuroquery.dto.DeleteDocumentResponse;
import com.neuroquery.dto.DocumentDetailResponse;
import com.neuroquery.dto.DocumentSummaryResponse;
import com.neuroquery.exception.EmbeddingException;
import com.neuroquery.exception.InvalidUploadException;
import com.neuroquery.exception.ResourceNotFoundException;
import com.neuroquery.service.DocumentService;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpStatus;
import org.springframework.mock.web.MockMultipartFile;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

@WebMvcTest(DocumentController.class)
@Import(SecurityConfig.class)
class DocumentControllerTest {

  @Autowired private MockMvc mockMvc;

  @MockitoBean private DocumentService documentService;

  @Test
  void uploadListGetAndDeleteEndpointsWork() throws Exception {
    UUID docId = UUID.randomUUID();
    DocumentDetailResponse detail =
        new DocumentDetailResponse(
            docId,
            "sample.pdf",
            1024L,
            2,
            "Sample summary",
            List.of("Question 1"),
            1700000000000L,
            "extracted",
            false,
            false,
            "queued",
            2,
            false,
            null,
            null,
            2,
            "application/pdf",
            "data:application/pdf;base64,JVBERi0xLjQ=");

    when(documentService.uploadAndProcessPdf(any())).thenReturn(detail);
    when(documentService.listDocuments())
        .thenReturn(
            List.of(
                new DocumentSummaryResponse(
                    docId,
                    "sample.pdf",
                    1024L,
                    2,
                    "Sample summary",
                    List.of("Question 1"),
                    1700000000000L,
                    "extracted",
                    false,
                    false,
                    "queued",
                    2,
                    false,
                    null,
                    null)));
    when(documentService.getDocument(docId)).thenReturn(detail);
    when(documentService.deleteDocument(docId)).thenReturn(new DeleteDocumentResponse(true, docId));

    MockMultipartFile file =
        new MockMultipartFile("file", "sample.pdf", "application/pdf", "%PDF-1.4".getBytes());

    mockMvc
        .perform(multipart("/api/documents/upload").file(file))
        .andExpect(status().isCreated())
        .andExpect(jsonPath("$.id").value(docId.toString()))
        .andExpect(jsonPath("$.indexingStatus").value("extracted"))
        .andExpect(jsonPath("$.chunkCount").value(2));

    mockMvc
        .perform(get("/api/documents"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.documents[0].id").value(docId.toString()))
        .andExpect(jsonPath("$.documents[0].name").value("sample.pdf"));

    mockMvc
        .perform(get("/api/documents/{id}", docId))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.id").value(docId.toString()))
        .andExpect(jsonPath("$.pageCount").value(2));

    mockMvc
        .perform(delete("/api/documents/{id}", docId))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.deleted").value(true))
        .andExpect(jsonPath("$.id").value(docId.toString()));
  }

  @Test
  void returns400OnInvalidUploadAnd404WhenMissing() throws Exception {
    UUID missingId = UUID.randomUUID();
    when(documentService.uploadAndProcessPdf(any()))
        .thenThrow(new InvalidUploadException("Uploaded PDF file is empty."));
    when(documentService.getDocument(missingId))
        .thenThrow(new ResourceNotFoundException("Document not found: " + missingId));

    MockMultipartFile empty =
        new MockMultipartFile("file", "empty.pdf", "application/pdf", new byte[0]);

    mockMvc
        .perform(multipart("/api/documents/upload").file(empty))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value("Uploaded PDF file is empty."));

    mockMvc
        .perform(get("/api/documents/{id}", missingId))
        .andExpect(status().isNotFound())
        .andExpect(jsonPath("$.status").value(404));
  }

  @Test
  void reindexEndpointReturnsReadyOr503WhenApiKeyMissing() throws Exception {
    UUID docId = UUID.randomUUID();
    DocumentDetailResponse ready =
        new DocumentDetailResponse(
            docId,
            "sample.pdf",
            1024L,
            1,
            "Summary",
            List.of(),
            1700000000000L,
            "ready",
            true,
            false,
            "queued",
            1,
            false,
            null,
            null,
            1,
            "application/pdf",
            "");

    when(documentService.reindexDocument(docId))
        .thenReturn(ready)
        .thenThrow(
            new EmbeddingException(
                "Gemini embedding service is unavailable because GEMINI_API_KEY is not configured.",
                HttpStatus.SERVICE_UNAVAILABLE));

    mockMvc
        .perform(post("/api/documents/{id}/reindex", docId))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.indexingStatus").value("ready"))
        .andExpect(jsonPath("$.textIndexReady").value(true));

    mockMvc
        .perform(post("/api/documents/{id}/reindex", docId))
        .andExpect(status().isServiceUnavailable())
        .andExpect(jsonPath("$.status").value(503));
  }
}
