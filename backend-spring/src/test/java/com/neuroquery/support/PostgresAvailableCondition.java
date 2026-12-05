package com.neuroquery.support;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.URI;
import org.junit.jupiter.api.extension.ConditionEvaluationResult;
import org.junit.jupiter.api.extension.ExecutionCondition;
import org.junit.jupiter.api.extension.ExtensionContext;

/**
 * Enables PostgreSQL-backed integration tests only when a PostgreSQL TCP endpoint is reachable.
 * Avoids faking PostgreSQL/pgvector behavior when no database server is available.
 */
public class PostgresAvailableCondition implements ExecutionCondition {

  @Override
  public ConditionEvaluationResult evaluateExecutionCondition(ExtensionContext context) {
    String dbUrl = System.getenv("DB_URL");
    if (dbUrl == null || dbUrl.isBlank()) {
      dbUrl = "jdbc:postgresql://localhost:5432/neuroquery";
    }

    String host = "localhost";
    int port = 5432;
    try {
      String stripped = dbUrl.startsWith("jdbc:") ? dbUrl.substring(5) : dbUrl;
      URI uri = URI.create(stripped);
      if (uri.getHost() != null) {
        host = uri.getHost();
      }
      if (uri.getPort() > 0) {
        port = uri.getPort();
      }
    } catch (Exception ignored) {
      // Fallback to default localhost:5432
    }

    try (Socket socket = new Socket()) {
      socket.connect(new InetSocketAddress(host, port), 500);
      return ConditionEvaluationResult.enabled("PostgreSQL is reachable at " + host + ":" + port);
    } catch (IOException ex) {
      return ConditionEvaluationResult.disabled(
          "PostgreSQL is unavailable at " + host + ":" + port + " (" + ex.getMessage() + ")");
    }
  }
}
