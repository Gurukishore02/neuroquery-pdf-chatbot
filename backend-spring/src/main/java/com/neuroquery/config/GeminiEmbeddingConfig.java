package com.neuroquery.config;

import org.springframework.ai.embedding.EmbeddingModel;
import org.springframework.ai.google.genai.embedding.GoogleGenAiEmbeddingConnectionDetails;
import org.springframework.ai.google.genai.text.GoogleGenAiTextEmbeddingModel;
import org.springframework.ai.google.genai.text.GoogleGenAiTextEmbeddingOptions;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Condition;
import org.springframework.context.annotation.ConditionContext;
import org.springframework.context.annotation.Conditional;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.type.AnnotatedTypeMetadata;
import org.springframework.util.StringUtils;

/**
 * Configures Spring AI's Google GenAI text embedding model only when a non-blank Gemini API key is provided.
 * Prevents startup failures when GEMINI_API_KEY is unset.
 */
@Configuration
public class GeminiEmbeddingConfig {

  @Bean
  @Conditional(GeminiApiKeyPresentCondition.class)
  public EmbeddingModel googleGenAiTextEmbeddingModel(
      @Value("${spring.ai.google.genai.embedding.api-key:}") String apiKey,
      @Value("${app.embedding.model:gemini-embedding-001}") String modelName) {
    GoogleGenAiEmbeddingConnectionDetails connectionDetails =
        GoogleGenAiEmbeddingConnectionDetails.builder().apiKey(apiKey.trim()).build();
    GoogleGenAiTextEmbeddingOptions options =
        GoogleGenAiTextEmbeddingOptions.builder().model(modelName).build();
    return new GoogleGenAiTextEmbeddingModel(connectionDetails, options);
  }

  static class GeminiApiKeyPresentCondition implements Condition {

    @Override
    public boolean matches(ConditionContext context, AnnotatedTypeMetadata metadata) {
      if (context.getEnvironment().containsProperty("spring.ai.google.genai.embedding.api-key")) {
        String configuredKey =
            context.getEnvironment().getProperty("spring.ai.google.genai.embedding.api-key");
        return StringUtils.hasText(configuredKey);
      }
      String envKey = context.getEnvironment().getProperty("GEMINI_API_KEY");
      return StringUtils.hasText(envKey);
    }
  }
}
