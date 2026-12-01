package com.wotb.web.sitefeedback;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.core.io.ClassPathResource;
import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.jdbc.datasource.init.ScriptUtils;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** V50 在 V49 两态基础上扩出回复线程：作者列可空（历史匿名行）、四态 CHECK、回复表级联删除。 */
@Testcontainers(disabledWithoutDocker = true)
class SiteFeedbackReplyMigrationTest {
    @Container static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>("postgres:18-alpine")
            .withDatabaseName("wotb").withUsername("wotb").withPassword("test-only");

    private JdbcTemplate jdbc;

    @BeforeEach void setup() throws Exception {
        final var ds = new DriverManagerDataSource(POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword());
        jdbc = new JdbcTemplate(ds);
        jdbc.execute("DROP TABLE IF EXISTS site_feedback_reply");
        jdbc.execute("DROP TABLE IF EXISTS site_feedback");
        jdbc.execute("DROP TABLE IF EXISTS ai_review_feedback");
        try (final var connection = ds.getConnection()) {
            ScriptUtils.executeSqlScript(connection, new ClassPathResource("db/migration/V46__create_ai_review_feedback.sql"));
            ScriptUtils.executeSqlScript(connection, new ClassPathResource("db/migration/V48__create_site_feedback.sql"));
            ScriptUtils.executeSqlScript(connection, new ClassPathResource("db/migration/V49__add_feedback_status.sql"));
        }
        jdbc.update("""
                INSERT INTO site_feedback (id, reason_codes, feedback_text, page_view, created_at, status)
                VALUES (11, CAST('["BUG"]' AS jsonb), 'legacy site', 'hof', TIMESTAMPTZ '2026-01-01T00:00:00Z', 'PENDING')
                """);
        jdbc.update("""
                INSERT INTO ai_review_feedback (id, reason_codes, feedback_text, ai_response_text, model, created_at, status)
                VALUES (21, CAST('["FACT_ERROR"]' AS jsonb), 'legacy ai', 'legacy reply', NULL,
                        TIMESTAMPTZ '2026-01-02T00:00:00Z', 'PENDING')
                """);
        try (final var connection = ds.getConnection()) {
            ScriptUtils.executeSqlScript(connection, new ClassPathResource("db/migration/V51__site_feedback_replies.sql"));
            ScriptUtils.executeSqlScript(connection, new ClassPathResource("db/migration/V52__site_feedback_reply_client_key.sql"));
        }
    }

    @Test void historicalRowsKeepNullableAuthorAndReadableTimestamps() {
        assertNull(jdbc.queryForObject("SELECT author_keycloak_user_id FROM site_feedback WHERE id = 11", String.class));
        assertNull(jdbc.queryForObject("SELECT author_username FROM site_feedback WHERE id = 11", String.class));
        assertNull(jdbc.queryForObject("SELECT author_display_name FROM site_feedback WHERE id = 11", String.class));
        assertNull(jdbc.queryForObject("SELECT author_last_read_id FROM site_feedback WHERE id = 11", Long.class));
        assertNull(jdbc.queryForObject("SELECT admin_last_read_id FROM site_feedback WHERE id = 11", Long.class));

        jdbc.update("""
                INSERT INTO site_feedback (reason_codes, author_keycloak_user_id, author_username, author_display_name)
                VALUES (CAST('["BUG"]' AS jsonb), 'kc-1', 'alice', 'Alice')
                """);
        assertEquals("alice", jdbc.queryForObject(
                "SELECT author_username FROM site_feedback WHERE author_keycloak_user_id = 'kc-1'", String.class));
    }

    @Test void widensStatusCheckToFourStatesAndKeepsAiReviewTwoStates() {
        for (final String status : new String[]{"PENDING", "REPLIED", "FIXED", "CLOSED"}) {
            jdbc.update("UPDATE site_feedback SET status = ? WHERE id = 11", status);
            assertEquals(status, jdbc.queryForObject("SELECT status FROM site_feedback WHERE id = 11", String.class));
        }
        assertThrows(DataAccessException.class,
                () -> jdbc.update("UPDATE site_feedback SET status = 'GONE' WHERE id = 11"));
        assertEquals(1L, jdbc.queryForObject(
                "SELECT count(*) FROM pg_constraint WHERE conname = 'site_feedback_status_check'", Long.class));
        // AI 复盘反馈保持 V49 的两态约束，不随站点反馈扩态
        assertThrows(DataAccessException.class, () -> jdbc.update(
                "UPDATE ai_review_feedback SET status = 'REPLIED' WHERE id = 21"));
        assertEquals("PENDING", jdbc.queryForObject(
                "SELECT status FROM ai_review_feedback WHERE id = 21", String.class));
    }

    @Test void replyTableRejectsUnknownRolesAndCascadesDeletion() {
        jdbc.update("""
                INSERT INTO site_feedback_reply (feedback_id, author_role, author_keycloak_user_id, author_display, body)
                VALUES (11, 'ADMIN', 'kc-admin', NULL, 'received')
                """);
        assertEquals(1L, jdbc.queryForObject("SELECT count(*) FROM site_feedback_reply", Long.class));
        assertThrows(DataAccessException.class, () -> jdbc.update("""
                INSERT INTO site_feedback_reply (feedback_id, author_role, author_keycloak_user_id, author_display, body)
                VALUES (11, 'MODERATOR', 'kc-admin', NULL, 'nope')
                """));
        jdbc.update("DELETE FROM site_feedback WHERE id = 11");
        assertEquals(0L, jdbc.queryForObject("SELECT count(*) FROM site_feedback_reply", Long.class));
        assertNotNull(jdbc.queryForObject(
                "SELECT indexname FROM pg_indexes WHERE indexname = 'site_feedback_reply_feedback_idx'", String.class));
        assertTrue(jdbc.queryForObject(
                "SELECT count(*) FROM pg_indexes WHERE indexname IN ('site_feedback_author_idx', 'site_feedback_reply_feedback_idx')",
                Long.class) >= 2);
    }
}
