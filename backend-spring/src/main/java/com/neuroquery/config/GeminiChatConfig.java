package com.neuroquery.config;

import com.google.genai.Client;
import org.springframework.ai.chat.model.ChatModel;
import org.springframework.ai.google.genai.GoogleGenAiChatModel;
import org.springframework.ai.google.genai.GoogleGenAiChatOptions;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Condition;
import org.springframework.context.annotation.ConditionContext;
import org.springframework.context.annotation.Conditional;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.type.AnnotatedTypeMetadata;
import org.springframework.util.StringUtils;

/**
 * Configures Spring AI's Google GenAI chat model only when a non-blank Gemini API key is provided.
 * Prevents startup failures when GEMINI_API_KEY is unset.
 */
@Configuration
public class GeminiChatConfig {

  @Bean
  @Conditional(GeminiChatApiKeyPresentCondition.class)
  public ChatModel googleGenAiChatModel(
      @Value("${spring.ai.google.genai.api-key:}") String apiKey,
      @Value("${app.rag.chat-model:gemini-2.5-flash}") String modelName) {
    Client client = Client.builder().apiKey(apiKey.trim()).build();
    GoogleGenAiChatOptions.Builder optionsBuilder = GoogleGenAiChatOptions.builder();
    optionsBuilder.model(modelName);
    return GoogleGenAiChatModel.builder()
        .genAiClient(client)
        .options(optionsBuilder.build())
        .build();
  }

  static class GeminiChatApiKeyPresentCondition implements Condition {

    @Override
    public boolean matches(ConditionContext context, AnnotatedTypeMetadata metadata) {
      if (context.getEnvironment().containsProperty("spring.ai.google.genai.api-key")) {
        String configuredKey = context.getEnvironment().getProperty("spring.ai.google.genai.api-key");
        return StringUtils.hasText(configuredKey);
      }
      String envKey = context.getEnvironment().getProperty("GEMINI_API_KEY");
      return StringUtils.hasText(envKey);
    }
  }
}
