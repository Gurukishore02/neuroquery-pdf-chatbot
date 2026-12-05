package com.neuroquery.support;

import java.sql.Connection;
import java.sql.DriverManager;
import org.junit.jupiter.api.extension.ConditionEvaluationResult;
import org.junit.jupiter.api.extension.ExecutionCondition;
import org.junit.jupiter.api.extension.ExtensionContext;

/**
 * Enables PostgreSQL-backed integration tests only when PostgreSQL is reachable and
 * configured credentials (DB_URL, DB_USERNAME, DB_PASSWORD) authenticate successfully.
 */
public class PostgresAvailableCondition implements ExecutionCondition {

  @Override
  public ConditionEvaluationResult evaluateExecutionCondition(ExtensionContext context) {
    String dbUrl = envOrDefault("DB_URL", "jdbc:postgresql://localhost:5432/neuroquery");
    String username = envOrDefault("DB_USERNAME", "postgres");
    String password = System.getenv("DB_PASSWORD");
    if (password == null) {
      password = "";
    }

    int previousTimeout = DriverManager.getLoginTimeout();
    try {
      DriverManager.setLoginTimeout(2);
      try (Connection ignored = DriverManager.getConnection(dbUrl, username, password)) {
        return ConditionEvaluationResult.enabled("PostgreSQL connection verified at " + dbUrl);
      }
    } catch (Exception ex) {
      return ConditionEvaluationResult.disabled(
          "PostgreSQL integration skipped for " + dbUrl + ": " + ex.getMessage());
    } finally {
      DriverManager.setLoginTimeout(previousTimeout);
    }
  }

  private String envOrDefault(String key, String fallback) {
    String value = System.getenv(key);
    return (value == null || value.isBlank()) ? fallback : value;
  }
}
