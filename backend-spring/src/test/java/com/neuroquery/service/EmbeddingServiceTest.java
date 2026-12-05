package com.neuroquery.service;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.google.genai.errors.ApiException;
import com.neuroquery.exception.EmbeddingException;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.ai.embedding.Embedding;
import org.springframework.ai.embedding.EmbeddingModel;
import org.springframework.ai.embedding.EmbeddingRequest;
import org.springframework.ai.embedding.EmbeddingResponse;
import org.springframework.ai.google.genai.text.GoogleGenAiTextEmbeddingOptions;
import org.springframework.http.HttpStatus;

class EmbeddingServiceTest {

  @Test
  void generatesBatched3072DimensionalEmbeddingsUsingGeminiEmbedding001() {
    EmbeddingModel model = mock(EmbeddingModel.class);
    AtomicInteger counter = new AtomicInteger(0);
    when(model.call(any(EmbeddingRequest.class)))
        .thenAnswer(
            invocation -> {
              EmbeddingRequest req = invocation.getArgument(0);
              List<Embedding> items = new java.util.ArrayList<>();
              for (int i = 0; i < req.getInstructions().size(); i++) {
                float[] vec = new float[3072];
                vec[0] = counter.incrementAndGet();
                items.add(new Embedding(vec, i));
              }
              return new EmbeddingResponse(items);
            });

    EmbeddingService service =
        new EmbeddingService(model, "gemini-embedding-001", 3072, 2, 3, 0);

    assertTrue(service.isAvailable());
    List<float[]> vectors =
        service.embedTexts(List.of("chunk1", "chunk2", "chunk3", "chunk4", "chunk5"));

    assertEquals(5, vectors.size());
    for (int i = 0; i < 5; i++) {
      assertEquals(3072, vectors.get(i).length);
      assertEquals((float) (i + 1), vectors.get(i)[0]);
    }

    ArgumentCaptor<EmbeddingRequest> captor = ArgumentCaptor.forClass(EmbeddingRequest.class);
    verify(model, times(3)).call(captor.capture());
    assertEquals(2, captor.getAllValues().get(0).getInstructions().size());
    assertEquals(2, captor.getAllValues().get(1).getInstructions().size());
    assertEquals(1, captor.getAllValues().get(2).getInstructions().size());
    GoogleGenAiTextEmbeddingOptions options =
        (GoogleGenAiTextEmbeddingOptions) captor.getAllValues().get(0).getOptions();
    assertEquals("gemini-embedding-001", options.getModel());
  }

  @Test
  void handlesMissingApiKeySafely() {
    EmbeddingService service =
        new EmbeddingService((EmbeddingModel) null, "gemini-embedding-001", 3072, 100, 3, 0);

    assertFalse(service.isAvailable());
    EmbeddingException ex =
        assertThrows(EmbeddingException.class, () -> service.embedText("hello world"));
    assertEquals(HttpStatus.SERVICE_UNAVAILABLE, ex.getStatus());
    assertTrue(ex.getMessage().contains("GEMINI_API_KEY"));
  }

  @Test
  void retriesTransientRateLimitAndSucceeds() {
    EmbeddingModel model = mock(EmbeddingModel.class);
    float[] expected = new float[3072];
    expected[0] = 0.42f;

    when(model.call(any(EmbeddingRequest.class)))
        .thenThrow(new RuntimeException("upstream", new ApiException(429, "RESOURCE_EXHAUSTED", "quota")))
        .thenReturn(new EmbeddingResponse(List.of(new Embedding(expected, 0))));

    EmbeddingService service =
        new EmbeddingService(model, "gemini-embedding-001", 3072, 100, 3, 0);

    float[] result = service.embedText("retry test");
    assertArrayEquals(expected, result);
    verify(model, times(2)).call(any(EmbeddingRequest.class));
  }

  @Test
  void throwsTooManyRequestsWhenRateLimitExhaustsRetries() {
    EmbeddingModel model = mock(EmbeddingModel.class);
    when(model.call(any(EmbeddingRequest.class)))
        .thenThrow(new ApiException(429, "RESOURCE_EXHAUSTED", "rate limit"));

    EmbeddingService service =
        new EmbeddingService(model, "gemini-embedding-001", 3072, 100, 2, 0);

    EmbeddingException ex =
        assertThrows(EmbeddingException.class, () -> service.embedText("rate limited"));
    assertEquals(HttpStatus.TOO_MANY_REQUESTS, ex.getStatus());
    verify(model, times(2)).call(any(EmbeddingRequest.class));
  }

  @Test
  void failsFastOnAuthenticationErrorWithoutRetrying() {
    EmbeddingModel model = mock(EmbeddingModel.class);
    when(model.call(any(EmbeddingRequest.class)))
        .thenThrow(new ApiException(401, "UNAUTHENTICATED", "invalid key"));

    EmbeddingService service =
        new EmbeddingService(model, "gemini-embedding-001", 3072, 100, 3, 0);

    EmbeddingException ex =
        assertThrows(EmbeddingException.class, () -> service.embedText("bad key"));
    assertEquals(HttpStatus.SERVICE_UNAVAILABLE, ex.getStatus());
    verify(model, times(1)).call(any(EmbeddingRequest.class));
  }

  @Test
  void rejectsMismatchedDimensionsWithoutTruncatingOrPadding() {
    EmbeddingModel model = mock(EmbeddingModel.class);
    when(model.call(any(EmbeddingRequest.class)))
        .thenReturn(new EmbeddingResponse(List.of(new Embedding(new float[768], 0))));

    EmbeddingService service =
        new EmbeddingService(model, "gemini-embedding-001", 3072, 100, 3, 0);

    EmbeddingException ex =
        assertThrows(EmbeddingException.class, () -> service.embedText("dim mismatch"));
    assertEquals(HttpStatus.BAD_GATEWAY, ex.getStatus());
    assertTrue(ex.getMessage().contains("3072"));
    assertTrue(ex.getMessage().contains("768"));
  }

  @Test
  void formatsPgVectorLiteral() {
    float[] vec = new float[3072];
    vec[0] = 0.5f;
    vec[3071] = -0.25f;

    String literal = EmbeddingService.toPgVectorLiteral(vec);
    assertTrue(literal.startsWith("[0.5,0.0,"));
    assertTrue(literal.endsWith(",-0.25]"));
  }
}
