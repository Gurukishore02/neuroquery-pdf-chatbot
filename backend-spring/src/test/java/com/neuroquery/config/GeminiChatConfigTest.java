package com.neuroquery.config;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;
import org.springframework.ai.chat.model.ChatModel;
import org.springframework.ai.google.genai.GoogleGenAiChatModel;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;

class GeminiChatConfigTest {

  private final ApplicationContextRunner contextRunner =
      new ApplicationContextRunner().withUserConfiguration(GeminiChatConfig.class);

  @Test
  void skipsChatModelBeanWhenApiKeyIsMissingWithoutFailingStartup() {
    contextRunner
        .withPropertyValues("spring.ai.google.genai.api-key=", "GEMINI_API_KEY=")
        .run(
            context -> {
              assertThat(context).hasNotFailed();
              assertThat(context).doesNotHaveBean(ChatModel.class);
            });
  }

  @Test
  void registersGoogleGenAiChatModelWhenApiKeyIsConfigured() {
    contextRunner
        .withPropertyValues(
            "spring.ai.google.genai.api-key=test-api-key",
            "app.rag.chat-model=gemini-2.5-flash")
        .run(
            context -> {
              assertThat(context).hasNotFailed();
              assertThat(context).hasSingleBean(ChatModel.class);
              assertThat(context.getBean(ChatModel.class)).isInstanceOf(GoogleGenAiChatModel.class);
            });
  }
}
