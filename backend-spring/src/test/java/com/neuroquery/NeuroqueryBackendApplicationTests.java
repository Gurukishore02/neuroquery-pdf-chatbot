package com.neuroquery;

import com.neuroquery.support.PostgresAvailableCondition;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.boot.test.context.SpringBootTest;

@SpringBootTest
@ExtendWith(PostgresAvailableCondition.class)
class NeuroqueryBackendApplicationTests {

  @Test
  void contextLoadsWithPostgresAndFlyway() {
  }
}
