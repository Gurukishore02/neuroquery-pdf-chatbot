package com.neuroquery.service;

import com.google.genai.errors.ApiException;
import com.neuroquery.entity.DocumentChunk;
import com.neuroquery.exception.EmbeddingException;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Objects;
import org.springframework.ai.embedding.Embedding;
import org.springframework.ai.embedding.EmbeddingModel;
import org.springframework.ai.embedding.EmbeddingRequest;
import org.springframework.ai.embedding.EmbeddingResponse;
import org.springframework.ai.google.genai.text.GoogleGenAiTextEmbeddingOptions;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.jspecify.annotations.Nullable;
import org.springframework.stereotype.Service;

/**
 * Generates Gemini text embeddings (gemini-embedding-001, 3072 dimensions) with batching,
 * transient rate-limit retries, dimension validation, and safe missing-key handling.
 */
@Service
public class EmbeddingService {

  private final EmbeddingModel embeddingModel;
  private final String modelName;
  private final int expectedDimensions;
  private final int batchSize;
  private final int maxRetries;
  private final long retryDelayMs;

  @Autowired
  public EmbeddingService(
      ObjectProvider<EmbeddingModel> embeddingModelProvider,
      @Value("${app.embedding.model:gemini-embedding-001}") String modelName,
      @Value("${app.embedding.expected-dimensions:3072}") int expectedDimensions,
      @Value("${app.embedding.batch-size:100}") int batchSize,
      @Value("${app.embedding.max-retries:3}") int maxRetries,
      @Value("${app.embedding.retry-delay-ms:1200}") long retryDelayMs) {
    this(
        embeddingModelProvider.getIfAvailable(),
        modelName,
        expectedDimensions,
        batchSize,
        maxRetries,
        retryDelayMs);
  }

  public EmbeddingService(
      @Nullable EmbeddingModel embeddingModel,
      String modelName,
      int expectedDimensions,
      int batchSize,
      int maxRetries,
      long retryDelayMs) {
    if (expectedDimensions <= 0) {
      throw new IllegalArgumentException("expectedDimensions must be positive.");
    }
    if (batchSize <= 0) {
      throw new IllegalArgumentException("batchSize must be positive.");
    }
    if (maxRetries < 1) {
      throw new IllegalArgumentException("maxRetries must be >= 1.");
    }
    if (retryDelayMs < 0) {
      throw new IllegalArgumentException("retryDelayMs must be >= 0.");
    }
    this.embeddingModel = embeddingModel;
    this.modelName =
        (modelName == null || modelName.isBlank()) ? "gemini-embedding-001" : modelName.trim();
    this.expectedDimensions = expectedDimensions;
    this.batchSize = batchSize;
    this.maxRetries = maxRetries;
    this.retryDelayMs = retryDelayMs;
  }

  public boolean isAvailable() {
    return embeddingModel != null;
  }

  public String getModelName() {
    return modelName;
  }

  public int getExpectedDimensions() {
    return expectedDimensions;
  }

  public float[] embedText(String text) {
    if (text == null || text.isBlank()) {
      throw new IllegalArgumentException("Text to embed must not be blank.");
    }
    return embedTexts(List.of(text)).get(0);
  }

  public List<float[]> embedTexts(List<String> texts) {
    if (texts == null || texts.isEmpty()) {
      return List.of();
    }
    EmbeddingModel model = getRequiredModel();
    for (int i = 0; i < texts.size(); i++) {
      String text = texts.get(i);
      if (text == null || text.isBlank()) {
        throw new IllegalArgumentException("Text at index " + i + " must not be blank.");
      }
    }

    List<float[]> allEmbeddings = new ArrayList<>(texts.size());
    for (int offset = 0; offset < texts.size(); offset += batchSize) {
      int end = Math.min(offset + batchSize, texts.size());
      List<String> batch = texts.subList(offset, end);
      allEmbeddings.addAll(embedBatchWithRetry(model, batch));
    }
    return allEmbeddings;
  }

  public static String toPgVectorLiteral(float[] vector) {
    Objects.requireNonNull(vector, "vector must not be null");
    if (vector.length != DocumentChunk.EMBEDDING_DIMENSIONS) {
      throw new IllegalArgumentException(
          "Expected " + DocumentChunk.EMBEDDING_DIMENSIONS + " dimensions, got " + vector.length);
    }
    StringBuilder sb = new StringBuilder(vector.length * 8);
    sb.append('[');
    for (int i = 0; i < vector.length; i++) {
      if (i > 0) {
        sb.append(',');
      }
      sb.append(vector[i]);
    }
    sb.append(']');
    return sb.toString();
  }

  private EmbeddingModel getRequiredModel() {
    if (embeddingModel == null) {
      throw new EmbeddingException(
          "Gemini embedding service is unavailable because GEMINI_API_KEY is not configured.",
          HttpStatus.SERVICE_UNAVAILABLE);
    }
    return embeddingModel;
  }

  private List<float[]> embedBatchWithRetry(EmbeddingModel model, List<String> batch) {
    GoogleGenAiTextEmbeddingOptions options =
        GoogleGenAiTextEmbeddingOptions.builder().model(modelName).build();
    EmbeddingRequest request = new EmbeddingRequest(batch, options);

    RuntimeException lastFailure = null;
    for (int attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        EmbeddingResponse response = model.call(request);
        return extractAndValidateVectors(response, batch.size());
      } catch (EmbeddingException ex) {
        throw ex;
      } catch (RuntimeException ex) {
        lastFailure = ex;
        boolean transientError = isTransientError(ex);
        if (!transientError || attempt >= maxRetries) {
          throw translateApiException(ex);
        }
        sleepBeforeRetry(attempt);
      }
    }
    throw translateApiException(
        lastFailure != null ? lastFailure : new IllegalStateException("Embedding call failed."));
  }

  private List<float[]> extractAndValidateVectors(EmbeddingResponse response, int expectedCount) {
    if (response == null || response.getResults() == null) {
      throw new EmbeddingException(
          "Gemini returned an empty embedding response.", HttpStatus.BAD_GATEWAY);
    }
    List<Embedding> results = response.getResults();
    if (results.size() != expectedCount) {
      throw new EmbeddingException(
          "Gemini returned incomplete embeddings: expected "
              + expectedCount
              + " vectors, got "
              + results.size(),
          HttpStatus.BAD_GATEWAY);
    }

    List<float[]> vectors = new ArrayList<>(results.size());
    for (int i = 0; i < results.size(); i++) {
      Embedding item = results.get(i);
      float[] output = item != null ? item.getOutput() : null;
      if (output == null || output.length == 0) {
        throw new EmbeddingException(
            "Gemini returned an empty embedding vector at batch index " + i + ".",
            HttpStatus.BAD_GATEWAY);
      }
      if (output.length != expectedDimensions) {
        throw new EmbeddingException(
            "Embedding dimension mismatch: expected "
                + expectedDimensions
                + " dimensions for model "
                + modelName
                + ", got "
                + output.length,
            HttpStatus.BAD_GATEWAY);
      }
      vectors.add(output);
    }
    return vectors;
  }

  private EmbeddingException translateApiException(Throwable ex) {
    ApiException apiEx = findCause(ex, ApiException.class);
    if (apiEx != null) {
      int code = apiEx.code();
      if (code == 429) {
        return new EmbeddingException(
            "Gemini embedding API rate limit exceeded (429). Please retry shortly.",
            HttpStatus.TOO_MANY_REQUESTS,
            ex);
      }
      if (code == 401 || code == 403) {
        return new EmbeddingException(
            "Gemini embedding API authentication failed (" + code + "). Check GEMINI_API_KEY.",
            HttpStatus.SERVICE_UNAVAILABLE,
            ex);
      }
      if (code == 503 || code >= 500) {
        return new EmbeddingException(
            "Gemini embedding service temporarily unavailable (" + code + ").",
            HttpStatus.SERVICE_UNAVAILABLE,
            ex);
      }
      return new EmbeddingException(
          "Gemini embedding API error (" + code + "): " + apiEx.message(),
          HttpStatus.BAD_GATEWAY,
          ex);
    }

    String msg = collectMessages(ex).toLowerCase(Locale.ROOT);
    if (msg.contains("429") || msg.contains("resource_exhausted") || msg.contains("rate limit")) {
      return new EmbeddingException(
          "Gemini embedding API rate limit exceeded. Please retry shortly.",
          HttpStatus.TOO_MANY_REQUESTS,
          ex);
    }
    if (msg.contains("api key") || msg.contains("unauthorized") || msg.contains("permission")) {
      return new EmbeddingException(
          "Gemini embedding API authentication failed. Check GEMINI_API_KEY.",
          HttpStatus.SERVICE_UNAVAILABLE,
          ex);
    }
    return new EmbeddingException(
        "Failed to generate Gemini embeddings: "
            + (ex.getMessage() != null ? ex.getMessage() : ex.getClass().getSimpleName()),
        HttpStatus.SERVICE_UNAVAILABLE,
        ex);
  }

  private boolean isTransientError(Throwable ex) {
    ApiException apiEx = findCause(ex, ApiException.class);
    if (apiEx != null) {
      int code = apiEx.code();
      return code == 429 || code == 500 || code == 502 || code == 503 || code == 504;
    }
    if (findCause(ex, IOException.class) != null) {
      return true;
    }
    String msg = collectMessages(ex).toLowerCase(Locale.ROOT);
    return msg.contains("429")
        || msg.contains("503")
        || msg.contains("resource_exhausted")
        || msg.contains("unavailable")
        || msg.contains("timeout")
        || msg.contains("econnreset")
        || msg.contains("connection reset");
  }

  private void sleepBeforeRetry(int attempt) {
    if (retryDelayMs <= 0) {
      return;
    }
    try {
      Thread.sleep(retryDelayMs * attempt);
    } catch (InterruptedException interrupted) {
      Thread.currentThread().interrupt();
      throw new EmbeddingException(
          "Embedding retry interrupted.", HttpStatus.SERVICE_UNAVAILABLE, interrupted);
    }
  }

  private static <T extends Throwable> T findCause(Throwable ex, Class<T> type) {
    Throwable current = ex;
    while (current != null) {
      if (type.isInstance(current)) {
        return type.cast(current);
      }
      current = current.getCause();
    }
    return null;
  }

  private static String collectMessages(Throwable ex) {
    StringBuilder sb = new StringBuilder();
    Throwable current = ex;
    while (current != null) {
      if (current.getMessage() != null) {
        sb.append(current.getMessage()).append(' ');
      }
      current = current.getCause();
    }
    return sb.toString();
  }
}
