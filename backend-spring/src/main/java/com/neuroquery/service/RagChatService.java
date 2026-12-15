package com.neuroquery.service;

import com.google.genai.errors.ApiException;
import com.neuroquery.dto.ChatHistoryItem;
import com.neuroquery.dto.ChatMessageResponse;
import com.neuroquery.dto.ChatRequest;
import com.neuroquery.dto.ChatResponse;
import com.neuroquery.dto.RetrievedChunk;
import com.neuroquery.entity.ChatConversation;
import com.neuroquery.entity.ChatMessage;
import com.neuroquery.entity.Document;
import com.neuroquery.entity.User;
import com.neuroquery.exception.DocumentNotReadyException;
import com.neuroquery.exception.RagChatException;
import com.neuroquery.exception.ResourceNotFoundException;
import com.neuroquery.repository.ChatConversationRepository;
import com.neuroquery.repository.ChatMessageRepository;
import com.neuroquery.repository.DocumentRepository;
import com.neuroquery.repository.UserRepository;
import com.neuroquery.util.TextSanitizer;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import org.jspecify.annotations.Nullable;
import org.springframework.ai.chat.messages.AssistantMessage;
import org.springframework.ai.chat.messages.Message;
import org.springframework.ai.chat.messages.SystemMessage;
import org.springframework.ai.chat.messages.UserMessage;
import org.springframework.ai.chat.model.ChatModel;
import org.springframework.ai.chat.prompt.Prompt;
import org.springframework.ai.google.genai.GoogleGenAiChatOptions;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.json.JsonMapper;

/**
 * Orchestrates grounded RAG question answering over retrieved PDF chunks and persists
 * conversation history in PostgreSQL.
 */
@Service
public class RagChatService {

  private static final String NOT_FOUND_ANSWER = "I couldn't find this information in the PDF.";
  private static final int MAX_EXCERPT_CHARS = 300;
  private static final Pattern DEICTIC_REFERENCE_PATTERN =
      Pattern.compile(
          "\\b(this|that|it|these|those|one|first|second|former|latter|above|previous|same|relevant)\\b",
          Pattern.CASE_INSENSITIVE);
  private static final Pattern SENTENCE_SPLIT_PATTERN =
      Pattern.compile("(?<=[.!?])\\s+");
  private static final Pattern WORD_TERM_PATTERN = Pattern.compile("[a-z0-9]+");

  private final ChatModel chatModel;
  private final JsonMapper jsonMapper;
  private final RetrievalService retrievalService;
  private final DocumentRepository documentRepository;
  private final UserRepository userRepository;
  private final ChatConversationRepository conversationRepository;
  private final ChatMessageRepository messageRepository;
  private final String defaultUserEmail;
  private final String chatModelName;
  private final int maxHistoryTurns;
  private final int maxRetries;
  private final long retryDelayMs;

  @Autowired
  public RagChatService(
      ObjectProvider<ChatModel> chatModelProvider,
      ObjectProvider<JsonMapper> jsonMapperProvider,
      RetrievalService retrievalService,
      DocumentRepository documentRepository,
      UserRepository userRepository,
      ChatConversationRepository conversationRepository,
      ChatMessageRepository messageRepository,
      @Value("${app.security.default-user-email:default@neuroquery.local}")
          String defaultUserEmail,
      @Value("${app.rag.chat-model:gemini-2.5-flash}") String chatModelName,
      @Value("${app.rag.max-history-turns:6}") int maxHistoryTurns,
      @Value("${app.rag.max-retries:3}") int maxRetries,
      @Value("${app.rag.retry-delay-ms:1200}") long retryDelayMs) {
    this(
        chatModelProvider.getIfAvailable(),
        jsonMapperProvider.getIfAvailable(() -> JsonMapper.builder().build()),
        retrievalService,
        documentRepository,
        userRepository,
        conversationRepository,
        messageRepository,
        defaultUserEmail,
        chatModelName,
        maxHistoryTurns,
        maxRetries,
        retryDelayMs);
  }

  public RagChatService(
      @Nullable ChatModel chatModel,
      JsonMapper jsonMapper,
      RetrievalService retrievalService,
      DocumentRepository documentRepository,
      UserRepository userRepository,
      ChatConversationRepository conversationRepository,
      ChatMessageRepository messageRepository,
      String defaultUserEmail,
      String chatModelName,
      int maxHistoryTurns,
      int maxRetries,
      long retryDelayMs) {
    this.chatModel = chatModel;
    this.jsonMapper = jsonMapper != null ? jsonMapper : JsonMapper.builder().build();
    this.retrievalService = retrievalService;
    this.documentRepository = documentRepository;
    this.userRepository = userRepository;
    this.conversationRepository = conversationRepository;
    this.messageRepository = messageRepository;
    this.defaultUserEmail = defaultUserEmail;
    this.chatModelName =
        (chatModelName == null || chatModelName.isBlank())
            ? "gemini-2.5-flash"
            : chatModelName.trim();
    this.maxHistoryTurns = Math.max(0, maxHistoryTurns);
    this.maxRetries = Math.max(1, maxRetries);
    this.retryDelayMs = Math.max(0L, retryDelayMs);
  }

  public boolean isChatModelAvailable() {
    return chatModel != null;
  }

  @Transactional
  public ChatResponse askQuestion(ChatRequest request) {
    if (request == null || request.question() == null || request.question().isBlank()) {
      throw new IllegalArgumentException("Question is required.");
    }
    String question = request.question().trim();

    List<UUID> targetDocumentIds = resolveTargetDocumentIds(request);
    if (targetDocumentIds.isEmpty()) {
      throw new IllegalArgumentException("At least one documentId is required.");
    }

    User owner = resolveOrCreateDefaultUser();
    List<Document> targetDocuments = new ArrayList<>(targetDocumentIds.size());
    for (UUID docId : targetDocumentIds) {
      Document doc =
          documentRepository
              .findByIdAndUserId(docId, owner.getId())
              .orElseThrow(() -> new ResourceNotFoundException("Document not found: " + docId));
      if (!doc.isTextIndexReady()) {
        String message =
            "error".equalsIgnoreCase(doc.getIndexingStatus())
                ? "Document text indexing failed: "
                    + (doc.getIndexingError() != null ? doc.getIndexingError() : "unknown error")
                : "Preparing document... Text chat will be available as soon as indexing finishes.";
        throw new DocumentNotReadyException(message, doc.getIndexingStatus());
      }
      targetDocuments.add(doc);
    }

    Document primaryDocument = targetDocuments.get(0);
    List<ChatHistoryItem> recentHistory = sanitizeHistory(request.history());
    boolean referencesConversation = DEICTIC_REFERENCE_PATTERN.matcher(question).find();
    List<ChatHistoryItem> relevantHistory = referencesConversation ? recentHistory : List.of();

    String retrievalQuery = buildRetrievalQuery(question, relevantHistory);
    List<RetrievedChunk> retrievedChunks =
        retrievalService.retrieveRelevantChunks(retrievalQuery, targetDocumentIds);

    if (retrievedChunks.isEmpty()) {
      ChatResponse outOfScope =
          new ChatResponse(
              NOT_FOUND_ANSWER, List.of(), "", false, "Out of Scope", List.of(), List.of());
      persistConversationTurn(primaryDocument, owner, question, outOfScope);
      return outOfScope;
    }

    ChatModel activeModel = getRequiredChatModel();
    String rawResponse = callChatModelWithRetry(activeModel, question, relevantHistory, retrievedChunks);
    ParsedAiAnswer parsed = parseAiResponse(rawResponse);

    boolean foundInDocument = parsed.isFoundInDocument();
    Set<Integer> allowedPages =
        retrievedChunks.stream()
            .map(RetrievedChunk::pageNumber)
            .collect(Collectors.toCollection(LinkedHashSet::new));

    List<Integer> finalPages;
    if (!foundInDocument) {
      finalPages = List.of();
    } else {
      List<Integer> validatedModelPages =
          parsed.pageNumbers().stream().filter(allowedPages::contains).distinct().toList();
      finalPages = validatedModelPages.isEmpty() ? List.copyOf(allowedPages) : validatedModelPages;
    }

    String conversationContext =
        relevantHistory.stream().map(ChatHistoryItem::text).collect(Collectors.joining(" "));
    String excerpt =
        foundInDocument
            ? selectRelevantEvidenceExcerpt(question, retrievedChunks, conversationContext)
            : "";

    String finalAnswer =
        (parsed.answer() == null || parsed.answer().isBlank())
            ? (foundInDocument ? "Answer generated from retrieved PDF content." : NOT_FOUND_ANSWER)
            : parsed.answer().trim();

    ChatResponse response =
        new ChatResponse(
            finalAnswer,
            finalPages,
            excerpt,
            foundInDocument,
            parsed.topic() != null ? parsed.topic() : "",
            parsed.suggestedFollowUps() != null ? parsed.suggestedFollowUps() : List.of(),
            List.of());

    persistConversationTurn(primaryDocument, owner, question, response);
    return response;
  }

  @Transactional(readOnly = true)
  public List<ChatMessageResponse> getChatHistory(UUID documentId) {
    User owner = userRepository.findByEmailIgnoreCase(defaultUserEmail).orElse(null);
    if (owner == null) {
      throw new ResourceNotFoundException("Document not found: " + documentId);
    }
    documentRepository
        .findByIdAndUserId(documentId, owner.getId())
        .orElseThrow(() -> new ResourceNotFoundException("Document not found: " + documentId));

    return conversationRepository
        .findByDocumentIdAndUserId(documentId, owner.getId())
        .map(
            conv ->
                messageRepository.findAllByConversationIdOrderByCreatedAtAsc(conv.getId()).stream()
                    .map(this::toMessageResponse)
                    .toList())
        .orElse(List.of());
  }

  @Transactional
  public void clearChatHistory(UUID documentId) {
    User owner = userRepository.findByEmailIgnoreCase(defaultUserEmail).orElse(null);
    if (owner == null) {
      throw new ResourceNotFoundException("Document not found: " + documentId);
    }
    documentRepository
        .findByIdAndUserId(documentId, owner.getId())
        .orElseThrow(() -> new ResourceNotFoundException("Document not found: " + documentId));

    conversationRepository
        .findByDocumentIdAndUserId(documentId, owner.getId())
        .ifPresent(
            conv -> {
              if (!conv.getMessages().isEmpty()) {
                List<ChatMessage> existing = new ArrayList<>(conv.getMessages());
                existing.forEach(conv::removeMessage);
                conversationRepository.flush();
              }
            });
  }

  private List<UUID> resolveTargetDocumentIds(ChatRequest request) {
    LinkedHashSet<UUID> ids = new LinkedHashSet<>();
    if (request.documentId() != null) {
      ids.add(request.documentId());
    }
    if (request.documentIds() != null) {
      for (UUID id : request.documentIds()) {
        if (id != null) {
          ids.add(id);
        }
      }
    }
    return List.copyOf(ids);
  }

  private List<ChatHistoryItem> sanitizeHistory(List<ChatHistoryItem> history) {
    if (history == null || history.isEmpty() || maxHistoryTurns == 0) {
      return List.of();
    }
    List<ChatHistoryItem> valid =
        history.stream()
            .filter(
                item ->
                    item != null
                        && ("user".equals(item.role()) || "assistant".equals(item.role()))
                        && item.text() != null
                        && !item.text().isBlank())
            .toList();
    if (valid.size() <= maxHistoryTurns) {
      return valid;
    }
    return valid.subList(valid.size() - maxHistoryTurns, valid.size());
  }

  private String buildRetrievalQuery(String question, List<ChatHistoryItem> relevantHistory) {
    if (relevantHistory.isEmpty()) {
      return question;
    }
    StringBuilder sb = new StringBuilder();
    sb.append("Current question: ").append(question);
    for (ChatHistoryItem turn : relevantHistory) {
      String snippet =
          turn.text().length() > 1200 ? turn.text().substring(0, 1200) : turn.text();
      sb.append('\n').append(turn.role()).append(": ").append(snippet);
    }
    return sb.toString();
  }

  private ChatModel getRequiredChatModel() {
    if (chatModel == null) {
      throw new RagChatException(
          "Gemini chat service is unavailable because GEMINI_API_KEY is not configured.",
          HttpStatus.SERVICE_UNAVAILABLE);
    }
    return chatModel;
  }

  private String callChatModelWithRetry(
      ChatModel model,
      String question,
      List<ChatHistoryItem> relevantHistory,
      List<RetrievedChunk> chunks) {
    List<Message> messages = new ArrayList<>();
    messages.add(
        new SystemMessage(
            """
            You are a precise PDF Q&A assistant.
            Answer ONLY using the retrieved document chunks provided by the user.
            Conversation history may resolve references like "it" or "that", but is never a factual source.
            If the retrieved chunks do not contain the answer, set "isFoundInDocument" to false and explain that the information is not in the provided PDF.
            Always cite exact page numbers from the retrieved chunks.
            Respond with ONLY a valid JSON object matching this schema:
            {
              "answer": "clear grounded answer in markdown",
              "pageNumbers": [1],
              "relevantExcerpt": "short verbatim quote from the retrieved chunks",
              "isFoundInDocument": true,
              "topic": "short 2-4 word topic label",
              "suggestedFollowUps": ["concise follow-up question"]
            }
            """));

    for (ChatHistoryItem turn : relevantHistory) {
      if ("assistant".equals(turn.role())) {
        messages.add(new AssistantMessage(turn.text()));
      } else {
        messages.add(new UserMessage(turn.text()));
      }
    }

    StringBuilder contextBuilder = new StringBuilder("Retrieved document chunks:\n");
    for (RetrievedChunk chunk : chunks) {
      contextBuilder
          .append(
              String.format(
                  Locale.ROOT,
                  "[Document: %s | Page: %d | Chunk: %d | Similarity: %.3f]%n%s%n%n",
                  chunk.documentName(),
                  chunk.pageNumber(),
                  chunk.chunkIndex(),
                  chunk.similarity(),
                  chunk.content()));
    }
    contextBuilder.append("Question: ").append(question);
    messages.add(new UserMessage(contextBuilder.toString()));

    GoogleGenAiChatOptions.Builder optionsBuilder = GoogleGenAiChatOptions.builder();
    optionsBuilder.model(chatModelName);
    optionsBuilder.responseMimeType("application/json");
    Prompt prompt = new Prompt(messages, optionsBuilder.build());

    RuntimeException lastFailure = null;
    for (int attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        org.springframework.ai.chat.model.ChatResponse response = model.call(prompt);
        if (response == null
            || response.getResult() == null
            || response.getResult().getOutput() == null) {
          throw new RagChatException("Gemini returned an empty chat response.", HttpStatus.BAD_GATEWAY);
        }
        return response.getResult().getOutput().getText();
      } catch (RagChatException ex) {
        throw ex;
      } catch (RuntimeException ex) {
        lastFailure = ex;
        if (!isTransientError(ex) || attempt >= maxRetries) {
          throw translateApiException(ex);
        }
        sleepBeforeRetry(attempt);
      }
    }
    throw translateApiException(
        lastFailure != null ? lastFailure : new IllegalStateException("Chat generation failed."));
  }

  private ParsedAiAnswer parseAiResponse(String rawText) {
    if (rawText == null || rawText.isBlank()) {
      return new ParsedAiAnswer("", List.of(), "", true, "", List.of());
    }
    String trimmed = rawText.trim();
    if (trimmed.startsWith("```")) {
      trimmed = trimmed.replaceFirst("^```(?:json)?\\s*", "").replaceFirst("\\s*```$", "").trim();
    }

    try {
      Map<String, Object> map =
          jsonMapper.readValue(trimmed, new TypeReference<Map<String, Object>>() {});
      String answer = asString(map.get("answer"));
      boolean isFound =
          !(map.get("isFoundInDocument") instanceof Boolean b) || b;
      String topic = asString(map.get("topic"));
      String excerpt = asString(map.get("relevantExcerpt"));
      List<Integer> pages = toIntList(map.get("pageNumbers"));
      List<String> followUps = toStringList(map.get("suggestedFollowUps"));
      return new ParsedAiAnswer(answer, pages, excerpt, isFound, topic, followUps);
    } catch (Exception ignored) {
      return new ParsedAiAnswer(trimmed, List.of(), "", true, "", List.of());
    }
  }

  private String selectRelevantEvidenceExcerpt(
      String question, List<RetrievedChunk> chunks, String conversationContext) {
    Set<String> queryTerms = extractConceptTerms(question + " " + conversationContext);
    record ScoredSentence(String sentence, int chunkOrder, int sentenceOrder, double score, int matches) {}

    List<ScoredSentence> candidates = new ArrayList<>();
    for (int chunkOrder = 0; chunkOrder < chunks.size(); chunkOrder++) {
      RetrievedChunk chunk = chunks.get(chunkOrder);
      List<String> sentences = splitSentences(chunk.content());
      for (int sentOrder = 0; sentOrder < sentences.size(); sentOrder++) {
        String sentence = sentences.get(sentOrder);
        Set<String> sentTerms = extractConceptTerms(sentence);
        int matched = 0;
        for (String term : queryTerms) {
          if (sentTerms.contains(term)) {
            matched++;
          }
        }
        double denom = Math.max(1, Math.min(queryTerms.size(), 6));
        double coverage = queryTerms.isEmpty() ? 0.0 : matched / denom;
        double score = coverage * 0.78 + Math.max(0.0, chunk.similarity()) * 0.18;
        candidates.add(new ScoredSentence(sentence, chunkOrder, sentOrder, score, matched));
      }
    }

    if (candidates.isEmpty()) {
      return "";
    }
    candidates.sort(Comparator.comparingDouble(ScoredSentence::score).reversed());
    ScoredSentence best = candidates.get(0);

    List<ScoredSentence> selected = new ArrayList<>();
    selected.add(best);
    for (int i = 1; i < candidates.size() && selected.size() < 3; i++) {
      ScoredSentence c = candidates.get(i);
      if (c.score() < best.score() - 0.16) {
        break;
      }
      boolean adjacent =
          c.chunkOrder() == best.chunkOrder()
              && Math.abs(c.sentenceOrder() - best.sentenceOrder()) == 1
              && c.score() >= best.score() - 0.24;
      if (c.matches() == 0 && !adjacent) {
        continue;
      }
      boolean duplicate =
          selected.stream().anyMatch(s -> s.sentence().equalsIgnoreCase(c.sentence()));
      if (!duplicate) {
        selected.add(c);
      }
    }

    selected.sort(
        Comparator.comparingInt(ScoredSentence::chunkOrder)
            .thenComparingInt(ScoredSentence::sentenceOrder));

    StringBuilder excerpt = new StringBuilder();
    for (ScoredSentence s : selected) {
      int remaining = MAX_EXCERPT_CHARS - excerpt.length() - (excerpt.isEmpty() ? 0 : 1);
      if (remaining < 40) {
        break;
      }
      String piece = s.sentence();
      if (piece.length() > remaining) {
        piece = piece.substring(0, Math.max(0, remaining - 3)).trim() + "...";
      }
      if (!excerpt.isEmpty()) {
        excerpt.append(' ');
      }
      excerpt.append(piece);
    }
    return excerpt.toString().trim();
  }

  private List<String> splitSentences(String text) {
    List<String> list = new ArrayList<>();
    if (text == null || text.isBlank()) {
      return list;
    }
    for (String part : SENTENCE_SPLIT_PATTERN.split(text.trim())) {
      String s = part.trim();
      if (!s.isEmpty()) {
        list.add(s);
      }
    }
    if (list.isEmpty()) {
      list.add(text.trim());
    }
    return list;
  }

  private Set<String> extractConceptTerms(String text) {
    Set<String> terms = new LinkedHashSet<>();
    if (text == null || text.isBlank()) {
      return terms;
    }
    Matcher matcher = WORD_TERM_PATTERN.matcher(text.toLowerCase(Locale.ROOT));
    while (matcher.find()) {
      String term = matcher.group();
      if (term.endsWith("s") && !term.endsWith("ss") && term.length() > 4) {
        term = term.substring(0, term.length() - 1);
      }
      if (term.length() > 2) {
        terms.add(term);
      }
    }
    return terms;
  }

  private void persistConversationTurn(
      Document document, User owner, String question, ChatResponse answer) {
    Document managedDocument =
        documentRepository
            .findByIdAndUserId(document.getId(), owner.getId())
            .orElseThrow(
                () -> new ResourceNotFoundException("Document not found: " + document.getId()));

    ChatConversation conversation =
        conversationRepository
            .findByDocumentIdAndUserId(managedDocument.getId(), owner.getId())
            .orElseGet(
                () -> {
                  ChatConversation created = new ChatConversation();
                  managedDocument.addConversation(created);
                  created.setUser(owner);
                  created.setTitle(TextSanitizer.stripNullChars(managedDocument.getName()));
                  return conversationRepository.saveAndFlush(created);
                });

    ChatMessage userMsg = new ChatMessage();
    userMsg.setRole("user");
    userMsg.setContent(TextSanitizer.stripNullCharsOrEmpty(question));
    conversation.addMessage(userMsg);
    messageRepository.saveAndFlush(userMsg);

    ChatMessage assistantMsg = new ChatMessage();
    assistantMsg.setRole("assistant");
    assistantMsg.setContent(TextSanitizer.stripNullCharsOrEmpty(answer.answer()));
    assistantMsg.setPageNumbers(new ArrayList<>(answer.pageNumbers()));
    assistantMsg.setRelevantExcerpt(TextSanitizer.stripNullCharsOrEmpty(answer.relevantExcerpt()));
    assistantMsg.setFoundInDocument(answer.isFoundInDocument());
    assistantMsg.setTopic(TextSanitizer.stripNullCharsOrEmpty(answer.topic()));
    assistantMsg.setSuggestedFollowUps(
        new ArrayList<>(TextSanitizer.sanitizeList(answer.suggestedFollowUps())));
    conversation.addMessage(assistantMsg);
    messageRepository.saveAndFlush(assistantMsg);
  }

  private User resolveOrCreateDefaultUser() {
    return userRepository
        .findByEmailIgnoreCase(defaultUserEmail)
        .orElseGet(
            () -> {
              User user = new User();
              user.setEmail(defaultUserEmail);
              user.setPasswordHash("PRE_AUTH_PLACEHOLDER");
              user.setFullName("Default User");
              user.setRole("USER");
              user.setEnabled(true);
              return userRepository.saveAndFlush(user);
            });
  }

  private ChatMessageResponse toMessageResponse(ChatMessage msg) {
    return new ChatMessageResponse(
        msg.getId(),
        msg.getRole(),
        msg.getContent(),
        msg.getPageNumbers(),
        msg.getRelevantExcerpt() != null ? msg.getRelevantExcerpt() : "",
        msg.isFoundInDocument(),
        msg.getTopic() != null ? msg.getTopic() : "",
        msg.getSuggestedFollowUps(),
        List.of(),
        msg.getCreatedAt() != null ? msg.getCreatedAt().toEpochMilli() : 0L);
  }

  private RagChatException translateApiException(Throwable ex) {
    ApiException apiEx = findCause(ex, ApiException.class);
    if (apiEx != null) {
      int code = apiEx.code();
      if (code == 429) {
        return new RagChatException(
            "Gemini chat API rate limit exceeded (429). Please retry shortly.",
            HttpStatus.TOO_MANY_REQUESTS,
            ex);
      }
      if (code == 401 || code == 403) {
        return new RagChatException(
            "Gemini chat API authentication failed (" + code + "). Check GEMINI_API_KEY.",
            HttpStatus.SERVICE_UNAVAILABLE,
            ex);
      }
      if (code == 503 || code >= 500) {
        return new RagChatException(
            "Gemini chat service temporarily unavailable (" + code + ").",
            HttpStatus.SERVICE_UNAVAILABLE,
            ex);
      }
      return new RagChatException(
          "Gemini chat API error (" + code + "): " + apiEx.message(), HttpStatus.BAD_GATEWAY, ex);
    }

    String msg = collectMessages(ex).toLowerCase(Locale.ROOT);
    if (msg.contains("429") || msg.contains("resource_exhausted") || msg.contains("rate limit")) {
      return new RagChatException(
          "Gemini chat API rate limit exceeded. Please retry shortly.",
          HttpStatus.TOO_MANY_REQUESTS,
          ex);
    }
    return new RagChatException(
        "Failed to generate Gemini chat response: "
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
      throw new RagChatException("Chat retry interrupted.", HttpStatus.SERVICE_UNAVAILABLE, interrupted);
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

  private static String asString(Object value) {
    return value != null ? String.valueOf(value) : "";
  }

  private static List<Integer> toIntList(Object value) {
    if (!(value instanceof List<?> list)) {
      return List.of();
    }
    List<Integer> out = new ArrayList<>();
    for (Object item : list) {
      if (item instanceof Number n) {
        out.add(n.intValue());
      } else if (item instanceof String s) {
        try {
          out.add(Integer.parseInt(s.trim()));
        } catch (NumberFormatException ignored) {
          // Skip unparseable page tokens
        }
      }
    }
    return out;
  }

  private static List<String> toStringList(Object value) {
    if (!(value instanceof List<?> list)) {
      return List.of();
    }
    List<String> out = new ArrayList<>();
    for (Object item : list) {
      if (item != null) {
        String s = String.valueOf(item).trim();
        if (!s.isEmpty()) {
          out.add(s);
        }
      }
    }
    return out;
  }

  private record ParsedAiAnswer(
      String answer,
      List<Integer> pageNumbers,
      String relevantExcerpt,
      boolean isFoundInDocument,
      String topic,
      List<String> suggestedFollowUps) {}
}
