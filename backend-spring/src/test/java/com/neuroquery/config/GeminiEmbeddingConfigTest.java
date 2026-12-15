package com.neuroquery.config;

import static org.assertj.core.api.Assertions.assertThat;

import com.neuroquery.service.EmbeddingService;
import org.junit.jupiter.api.Test;
import org.springframework.ai.embedding.EmbeddingModel;
import org.springframework.ai.google.genai.text.GoogleGenAiTextEmbeddingModel;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;

class GeminiEmbeddingConfigTest {

  private final ApplicationContextRunner contextRunner =
      new ApplicationContextRunner().withUserConfiguration(GeminiEmbeddingConfig.class, EmbeddingService.class);

  @Test
  void skipsEmbeddingModelBeanWhenApiKeyIsMissingWithoutFailingStartup() {
    contextRunner
        .withPropertyValues("spring.ai.google.genai.embedding.api-key=", "GEMINI_API_KEY=")
        .run(
            context -> {
              assertThat(context).hasNotFailed();
              assertThat(context).doesNotHaveBean(EmbeddingModel.class);
              EmbeddingService service = context.getBean(EmbeddingService.class);
              assertThat(service.isAvailable()).isFalse();
            });
  }

  @Test
  void registersGoogleGenAiTextEmbeddingModelWhenApiKeyIsConfigured() {
    contextRunner
        .withPropertyValues(
            "spring.ai.google.genai.embedding.api-key=test-api-key",
            "app.embedding.model=gemini-embedding-001")
        .run(
            context -> {
              assertThat(context).hasNotFailed();
              assertThat(context).hasSingleBean(EmbeddingModel.class);
              assertThat(context.getBean(EmbeddingModel.class))
                  .isInstanceOf(GoogleGenAiTextEmbeddingModel.class);
              EmbeddingService service = context.getBean(EmbeddingService.class);
              assertThat(service.isAvailable()).isTrue();
              assertThat(service.getModelName()).isEqualTo("gemini-embedding-001");
              assertThat(service.getExpectedDimensions()).isEqualTo(3072);
            });
  }
}
