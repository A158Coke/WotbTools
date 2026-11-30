package com.wotb.web.sitefeedback;

import com.github.dockerjava.api.model.ExposedPort;
import com.github.dockerjava.api.model.PortBinding;
import com.github.dockerjava.api.model.Ports;
import com.wotb.web.sitefeedback.dto.MySiteFeedbackThread;
import com.wotb.web.sitefeedback.dto.SiteFeedbackAuthor;
import com.wotb.web.sitefeedback.dto.SiteFeedbackRecord;
import com.wotb.web.sitefeedback.dto.SiteFeedbackReplyAuthorRole;
import com.wotb.web.sitefeedback.dto.SiteFeedbackStatus;
import com.wotb.web.sitefeedback.repository.SiteFeedbackRepository;
import com.wotb.web.sitefeedback.service.SiteFeedbackService;
import com.wotb.web.util.apierror.ApiErrorCode;
import com.wotb.web.util.apierror.ApiException;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.jdbc.datasource.init.ScriptUtils;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.postgresql.PostgreSQLContainer;
import tools.jackson.databind.json.JsonMapper;

import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

@Testcontainers
class SiteFeedbackReplyPersistenceTest {
    @Container static final PostgreSQLContainer POSTGRES = new PostgreSQLContainer("postgres:18-alpine")
            .withDatabaseName("wotb").withUsername("wotb").withPassword("test-only")
            .withCreateContainerCmdModifier(command -> command.getHostConfig().withPortBindings(
                    new PortBinding(Ports.Binding.bindIp("127.0.0.1"), new ExposedPort(5432))));
    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final SiteFeedbackAuthor ALICE = new SiteFeedbackAuthor("kc-alice", "alice", "Alice");
    private static final SiteFeedbackAuthor ADMIN = new SiteFeedbackAuthor("kc-admin", "admin", null);
    private SiteFeedbackService service;
    private JdbcTemplate jdbc;
    private DriverManagerDataSource ds;

    @BeforeEach void setup() throws Exception {
        ds = new DriverManagerDataSource(POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword());
        jdbc = new JdbcTemplate(ds);
        jdbc.execute("DROP TABLE IF EXISTS site_feedback_reply");
        jdbc.execute("DROP TABLE IF EXISTS site_feedback");
        jdbc.execute("DROP TABLE IF EXISTS ai_review_feedback");
        try (final var connection = ds.getConnection()) {
            ScriptUtils.executeSqlScript(connection, new ClassPathResource("db/migration/V46__create_ai_review_feedback.sql"));
            ScriptUtils.executeSqlScript(connection, new ClassPathResource("db/migration/V48__create_site_feedback.sql"));
            ScriptUtils.executeSqlScript(connection, new ClassPathResource("db/migration/V49__add_feedback_status.sql"));
            ScriptUtils.executeSqlScript(connection, new ClassPathResource("db/migration/V51__site_feedback_replies.sql"));
            ScriptUtils.executeSqlScript(connection, new ClassPathResource("db/migration/V52__site_feedback_reply_client_key.sql"));
        }
        service = new SiteFeedbackService(new SiteFeedbackRepository(jdbc));
    }

    private String createAsAlice() {
        return service.create(JSON.readTree("{\"reasonCodes\":[\"BUG\"],\"feedbackText\":\"note\",\"pageView\":\"hof\"}"),
                ALICE).id();
    }

    @Test void adminReplyMovesStatusToRepliedAndAuthorReadClearsUnread() {
        final String id = createAsAlice();
        final var adminReply = service.replyAsAdmin(ADMIN.keycloakUserId(), id,
                stream("{\"body\":\"received\",\"clientKey\":\"clientkey001\"}"));
        assertEquals(SiteFeedbackReplyAuthorRole.ADMIN, adminReply.authorRole());
        assertEquals("received", adminReply.body());
        final var afterAdmin = service.get(id);
        assertEquals(SiteFeedbackStatus.REPLIED, afterAdmin.status());
        assertEquals(1, afterAdmin.replyCount());
        assertEquals(0, afterAdmin.unreadAuthorReplies());
        assertEquals(1, service.myUnreadCount(ALICE.keycloakUserId()).count());

        final var thread = service.myThread(ALICE.keycloakUserId(), id);
        assertEquals(1, thread.replies().size());
        assertEquals(1, thread.unreadCount());
        service.markMineRead(ALICE.keycloakUserId(), id, stream("{\"lastReplyId\":\"" + adminReply.id() + "\"}"));
        assertEquals(0, service.myUnreadCount(ALICE.keycloakUserId()).count());
        assertEquals(0, service.myThread(ALICE.keycloakUserId(), id).unreadCount());

        final var authorReply = service.replyAsAuthor(ALICE.keycloakUserId(), ALICE.username(), ALICE.displayName(),
                id, stream("{\"body\":\"thanks\",\"clientKey\":\"clientkey002\"}"));
        assertEquals(SiteFeedbackReplyAuthorRole.AUTHOR, authorReply.authorRole());
        assertEquals("Alice", authorReply.authorDisplay());
        final var afterAuthor = service.get(id);
        assertEquals(SiteFeedbackStatus.PENDING, afterAuthor.status());
        assertEquals(2, afterAuthor.replyCount());
        assertEquals(1, afterAuthor.unreadAuthorReplies());
        assertEquals(0, service.myUnreadCount(ALICE.keycloakUserId()).count());
        final var mine = service.listMine(ALICE.keycloakUserId(), 0, 25);
        assertEquals(1, mine.totalItems());
        assertEquals(2, mine.items().getFirst().replyCount());
        assertEquals(0, mine.items().getFirst().unreadCount());
    }

    @Test void readPositionAdvancesOnlyToTheGivenReply() {
        final String id = createAsAlice();
        final var first = service.replyAsAdmin(ADMIN.keycloakUserId(), id, stream("{\"body\":\"first\",\"clientKey\":\"clientkey003\"}"));
        final var second = service.replyAsAdmin(ADMIN.keycloakUserId(), id, stream("{\"body\":\"second\",\"clientKey\":\"clientkey004\"}"));
        // 作者只读到第一条：第二条保持未读（读位置按回复 id，不依赖事务时间戳）
        service.markMineRead(ALICE.keycloakUserId(), id, stream("{\"lastReplyId\":\"" + first.id() + "\"}"));
        assertEquals(1, service.myUnreadCount(ALICE.keycloakUserId()).count());
        assertEquals(1, service.myThread(ALICE.keycloakUserId(), id).unreadCount());
        service.markMineRead(ALICE.keycloakUserId(), id, stream("{\"lastReplyId\":\"" + second.id() + "\"}"));
        assertEquals(0, service.myUnreadCount(ALICE.keycloakUserId()).count());
        // 乱序重试：更早的读位置不得让已推进的位置回退
        service.markMineRead(ALICE.keycloakUserId(), id, stream("{\"lastReplyId\":\"" + first.id() + "\"}"));
        assertEquals(0, service.myUnreadCount(ALICE.keycloakUserId()).count());
        // 管理员发来第 3 条后，作者从旧快照（只读到第 2 条）直接回复：
        // 回复不代读，未见过的第 3 条必须仍计入线程与总未读
        final var third = service.replyAsAdmin(ADMIN.keycloakUserId(), id, stream("{\"body\":\"third\",\"clientKey\":\"clientkey005\"}"));
        service.replyAsAuthor(ALICE.keycloakUserId(), ALICE.username(), ALICE.displayName(),
                id, stream("{\"body\":\"acknowledged\",\"clientKey\":\"clientkey006\"}"));
        assertEquals(1, service.myUnreadCount(ALICE.keycloakUserId()).count());
        assertEquals(1, service.myThread(ALICE.keycloakUserId(), id).unreadCount());
        // 显式读到第 3 条后才清零
        service.markMineRead(ALICE.keycloakUserId(), id, stream("{\"lastReplyId\":\"" + third.id() + "\"}"));
        assertEquals(0, service.myUnreadCount(ALICE.keycloakUserId()).count());
        // 从未标记已读直接回复：未见的对方回复同样保持未读，直到显式读到
        final String other = createAsAlice();
        final var only = service.replyAsAdmin(ADMIN.keycloakUserId(), other, stream("{\"body\":\"only\",\"clientKey\":\"clientkey007\"}"));
        service.replyAsAuthor(ALICE.keycloakUserId(), ALICE.username(), ALICE.displayName(),
                other, stream("{\"body\":\"got it\",\"clientKey\":\"clientkey008\"}"));
        assertEquals(1, service.myUnreadCount(ALICE.keycloakUserId()).count());
        assertEquals(1, service.myThread(ALICE.keycloakUserId(), other).unreadCount());
        service.markMineRead(ALICE.keycloakUserId(), other, stream("{\"lastReplyId\":\"" + only.id() + "\"}"));
        assertEquals(0, service.myUnreadCount(ALICE.keycloakUserId()).count());
        // lastReplyId 不属于该反馈（或该用户）→ 404，不产生副作用
        final var crossThread = assertThrows(ApiException.class,
                () -> service.markMineRead(ALICE.keycloakUserId(), other, stream("{\"lastReplyId\":\"" + first.id() + "\"}")));
        assertEquals(ApiErrorCode.RESOURCE_NOT_FOUND, crossThread.errorCode());
        final var foreign = assertThrows(ApiException.class,
                () -> service.markMineRead("kc-bob", other, stream("{\"lastReplyId\":\"" + first.id() + "\"}")));
        assertEquals(ApiErrorCode.RESOURCE_NOT_FOUND, foreign.errorCode());
        final var unknown = assertThrows(ApiException.class,
                () -> service.markAdminRead("999999999", stream("{\"lastReplyId\":\"" + first.id() + "\"}")));
        assertEquals(ApiErrorCode.RESOURCE_NOT_FOUND, unknown.errorCode());
        for (final String body : List.of("{}", "{\"lastReplyId\":\"0\"}", "{\"lastReplyId\":\"nope\"}", "{\"lastReplyId\":1}", "not-json", "")) {
            assertThrows(ApiException.class,
                    () -> service.markMineRead(ALICE.keycloakUserId(), id, stream(body)), body);
        }
        assertThrows(ApiException.class, () -> service.markMineRead(ALICE.keycloakUserId(), id, stream("")));
    }

    @Test void adminReplyDoesNotStampAuthorRepliesItDidNotRead() {
        final String id = createAsAlice();
        // 作者发来一条：管理员未读 1（尚未打开线程）
        final var authorReply = service.replyAsAuthor(ALICE.keycloakUserId(), ALICE.username(), ALICE.displayName(),
                id, stream("{\"body\":\"question\",\"clientKey\":\"clientkey009\"}"));
        assertEquals(1, service.get(id).unreadAuthorReplies());
        // 管理员从旧快照直接回复：不得把未见的作者回复标记为已读
        service.replyAsAdmin(ADMIN.keycloakUserId(), id, stream("{\"body\":\"answer\",\"clientKey\":\"clientkey010\"}"));
        assertEquals(1, service.get(id).unreadAuthorReplies());
        // 显式读到该条后才清零
        service.markAdminRead(id, stream("{\"lastReplyId\":\"" + authorReply.id() + "\"}"));
        assertEquals(0, service.get(id).unreadAuthorReplies());
    }

    @Test void cursorPagingStaysStableAcrossConcurrentInsertAndDelete() {
        final String first = createAsAlice();
        final String second = createAsAlice();
        final String third = createAsAlice();
        // 首页（新→旧）：third, second
        final var page0 = service.listMine(ALICE.keycloakUserId(), 0, 2);
        assertEquals(List.of(third, second), page0.items().stream().map(item -> item.id()).toList());
        // 翻页期间插入更新的 feedback、删除已加载的 second：id 游标仍只返回更旧的 first，
        // 不重复已加载行，也不因删除前移而漏行
        final String newer = createAsAlice();
        jdbc.update("DELETE FROM site_feedback WHERE id = ?", Long.parseLong(second));
        final var page1 = service.listMine(ALICE.keycloakUserId(), 1, 2, Long.parseLong(second));
        assertEquals(List.of(first), page1.items().stream().map(item -> item.id()).toList());
        // 无 beforeId 的首屏刷新看到最新行（新插入的 newer 不进入游标页）
        assertEquals(newer, service.listMine(ALICE.keycloakUserId(), 0, 2).items().getFirst().id());
    }

    @Test void hasMoreReflectsCursorRowsNotWholeTableCount() {
        final String first = createAsAlice();
        final String second = createAsAlice();
        final String third = createAsAlice();
        final String fourth = createAsAlice();
        final String fifth = createAsAlice();
        final var page0 = service.listMine(ALICE.keycloakUserId(), 0, 2);
        assertEquals(List.of(fifth, fourth), page0.items().stream().map(item -> item.id()).toList());
        assertTrue(page0.hasMore());
        // 删除已加载行：全库 count 降到 4（totalPages=2），但游标后仍有 3,2,1
        jdbc.update("DELETE FROM site_feedback WHERE id = ?", Long.parseLong(fifth));
        final var page1 = service.listMine(ALICE.keycloakUserId(), 1, 2, Long.parseLong(fourth));
        assertEquals(List.of(third, second), page1.items().stream().map(item -> item.id()).toList());
        assertTrue(page1.hasMore());
        final var page2 = service.listMine(ALICE.keycloakUserId(), 2, 2, Long.parseLong(second));
        assertEquals(List.of(first), page2.items().stream().map(item -> item.id()).toList());
        assertFalse(page2.hasMore());
    }

    @Test void readMarkersOnlyAcceptOpponentRoleReplies() {
        final String id = createAsAlice();
        final var adminReply = service.replyAsAdmin(ADMIN.keycloakUserId(), id, stream("{\"body\":\"seen?\",\"clientKey\":\"clientkey011\"}"));
        final var authorReply = service.replyAsAuthor(ALICE.keycloakUserId(), ALICE.username(), ALICE.displayName(),
                id, stream("{\"body\":\"echo\",\"clientKey\":\"clientkey012\"}"));
        // 作者侧读位置指向自己的回复 → 404，管理员未读仍为 1 条
        assertEquals(ApiErrorCode.RESOURCE_NOT_FOUND, apiError(
                () -> service.markMineRead(ALICE.keycloakUserId(), id, stream("{\"lastReplyId\":\"" + authorReply.id() + "\"}"))));
        assertEquals(1, service.get(id).unreadAuthorReplies());
        // 管理员侧读位置指向管理员自己的回复 → 404，未读不被清空
        assertEquals(ApiErrorCode.RESOURCE_NOT_FOUND, apiError(
                () -> service.markAdminRead(id, stream("{\"lastReplyId\":\"" + adminReply.id() + "\"}"))));
        assertEquals(1, service.get(id).unreadAuthorReplies());
        // 指向对方角色（作者回复）→ 正常推进并清空管理员未读
        service.markAdminRead(id, stream("{\"lastReplyId\":\"" + authorReply.id() + "\"}"));
        assertEquals(0, service.get(id).unreadAuthorReplies());
    }

    @Test void threadDetailNeverMixesRepliesWithStaleStateUnderConcurrentCommit() throws Exception {
        final String id = createAsAlice();
        try (final var writer = ds.getConnection()) {
            writer.setAutoCommit(false);
            try (final var statement = writer.createStatement()) {
                statement.executeUpdate("INSERT INTO site_feedback_reply"
                        + " (feedback_id, author_role, author_keycloak_user_id, body)"
                        + " VALUES (" + id + ", 'ADMIN', 'kc-admin', 'racy')");
                statement.executeUpdate("UPDATE site_feedback SET status = 'REPLIED' WHERE id = " + id);
            }
            // 回复事务未提交：详情（状态/计数/replies 取自同一语句快照）整体停在回复前
            final var authorBefore = service.myThread(ALICE.keycloakUserId(), id);
            assertEquals(0, authorBefore.replies().size());
            assertEquals(0, authorBefore.unreadCount());
            assertEquals(SiteFeedbackStatus.PENDING, authorBefore.status());
            final var adminBefore = service.get(id);
            assertEquals(0, adminBefore.replyCount());
            assertEquals(0, adminBefore.replies().size());
            writer.commit();
        }
        // 提交后：整体是回复后状态，reply_count 与 replies 数组长度一致，绝不出现混合快照
        final var authorAfter = service.myThread(ALICE.keycloakUserId(), id);
        assertEquals(1, authorAfter.replies().size());
        assertEquals(1, authorAfter.unreadCount());
        assertEquals(SiteFeedbackStatus.REPLIED, authorAfter.status());
        final var adminAfter = service.get(id);
        assertEquals(1, adminAfter.replyCount());
        assertEquals(1, adminAfter.replies().size());
        assertEquals(SiteFeedbackStatus.REPLIED, adminAfter.status());
    }

    @Test void legacyAnonymousRowRejectsAdminReplyAndShowsNoAuthor() {
        jdbc.update("""
                INSERT INTO site_feedback (id, reason_codes, feedback_text, page_view, created_at, status)
                VALUES (11, CAST('["BUG"]' AS jsonb), 'legacy site', 'hof', TIMESTAMPTZ '2026-01-01T00:00:00Z', 'PENDING')
                """);
        final var legacy = service.get("11");
        assertTrue(!legacy.hasAuthor());
        final var ex = assertThrows(ApiException.class,
                () -> service.replyAsAdmin(ADMIN.keycloakUserId(), "11", stream("{\"body\":\"hi\",\"clientKey\":\"clientkey013\"}")));
        assertEquals(ApiErrorCode.INVALID_REQUEST, ex.errorCode());
        assertEquals(0, service.list(0, 25, null).items().getFirst().replyCount());
    }

    @Test void authorScopeIsEnforcedPerUser() {
        final String id = createAsAlice();
        assertEquals(ApiErrorCode.RESOURCE_NOT_FOUND, apiError(() -> service.myThread("kc-bob", id)));
        assertEquals(ApiErrorCode.RESOURCE_NOT_FOUND,
                apiError(() -> service.markMineRead("kc-bob", id, stream("{\"lastReplyId\":\"1\"}"))));
        assertEquals(ApiErrorCode.RESOURCE_NOT_FOUND,
                apiError(() -> service.replyAsAuthor("kc-bob", "bob", null, id, stream("{\"body\":\"hi\",\"clientKey\":\"clientkey014\"}"))));
        assertEquals(0, service.listMine("kc-bob", 0, 25).totalItems());
        assertEquals(0, service.myUnreadCount("kc-bob").count());
    }

    @Test void deletingFeedbackCascadesReplies() {
        final String id = createAsAlice();
        service.replyAsAdmin(ADMIN.keycloakUserId(), id, stream("{\"body\":\"received\",\"clientKey\":\"clientkey015\"}"));
        service.replyAsAuthor(ALICE.keycloakUserId(), ALICE.username(), ALICE.displayName(), id, stream("{\"body\":\"thanks\",\"clientKey\":\"clientkey016\"}"));
        assertEquals(2, jdbc.queryForObject(
                "SELECT count(*) FROM site_feedback_reply WHERE feedback_id = ?", Integer.class, Long.parseLong(id)));
        service.delete(id);
        assertEquals(0, jdbc.queryForObject("SELECT count(*) FROM site_feedback_reply", Integer.class));
    }

    @Test void replyCreationIsIdempotentPerClientKey() {
        final String id = createAsAlice();
        final var first = service.replyAsAdmin(ADMIN.keycloakUserId(), id,
                stream("{\"body\":\"once\",\"clientKey\":\"admin-retry-1\"}"));
        // 201 丢失后的重试：同一发送方同一 key → 返回原回复，不新增行
        final var retried = service.replyAsAdmin(ADMIN.keycloakUserId(), id,
                stream("{\"body\":\"once\",\"clientKey\":\"admin-retry-1\"}"));
        assertEquals(first.id(), retried.id());
        assertEquals(1, service.get(id).replyCount());
        assertEquals(1, jdbc.queryForObject(
                "SELECT count(*) FROM site_feedback_reply WHERE feedback_id = ?", Integer.class, Long.parseLong(id)));
        // 不同 key 才是新回复
        service.replyAsAdmin(ADMIN.keycloakUserId(), id, stream("{\"body\":\"once\",\"clientKey\":\"admin-retry-2\"}"));
        assertEquals(2, service.get(id).replyCount());
        // 作者侧同样幂等
        final var authorFirst = service.replyAsAuthor(ALICE.keycloakUserId(), ALICE.username(), ALICE.displayName(),
                id, stream("{\"body\":\"thanks\",\"clientKey\":\"author-retry-1\"}"));
        final var authorRetried = service.replyAsAuthor(ALICE.keycloakUserId(), ALICE.username(), ALICE.displayName(),
                id, stream("{\"body\":\"thanks\",\"clientKey\":\"author-retry-1\"}"));
        assertEquals(authorFirst.id(), authorRetried.id());
        // 幂等回放不得再次推进状态：管理员侧重试不覆盖期间改成的新状态
        jdbc.update("UPDATE site_feedback SET status = 'FIXED' WHERE id = ?", Long.parseLong(id));
        service.replyAsAdmin(ADMIN.keycloakUserId(), id, stream("{\"body\":\"once\",\"clientKey\":\"admin-retry-1\"}"));
        assertEquals("FIXED", jdbc.queryForObject(
                "SELECT status FROM site_feedback WHERE id = ?", String.class, Long.parseLong(id)));
        // 作者侧重试不覆盖 CLOSED
        jdbc.update("UPDATE site_feedback SET status = 'CLOSED' WHERE id = ?", Long.parseLong(id));
        service.replyAsAuthor(ALICE.keycloakUserId(), ALICE.username(), ALICE.displayName(),
                id, stream("{\"body\":\"thanks\",\"clientKey\":\"author-retry-1\"}"));
        assertEquals("CLOSED", jdbc.queryForObject(
                "SELECT status FROM site_feedback WHERE id = ?", String.class, Long.parseLong(id)));
    }

    @Test void replyBodyValidationAndStatusStamping() {
        final String id = createAsAlice();
        for (final String body : List.of(
                "{\"body\":\"  \",\"clientKey\":\"body-blank-1\"}",
                "{}",
                "{\"body\":\"bad\\u0000text\",\"clientKey\":\"body-nul-1\"}",
                "{\"body\":\"" + "a".repeat(4001) + "\",\"clientKey\":\"body-long-1\"}",
                "{\"body\":\"hi\",\"extra\":1,\"clientKey\":\"body-extra-1\"}",
                "{\"body\":\"hi\"}",
                "{\"body\":\"hi\",\"clientKey\":\"short\"}",
                "not-json")) {
            assertThrows(ApiException.class,
                    () -> service.replyAsAdmin(ADMIN.keycloakUserId(), id, stream(body)), body);
        }
        assertEquals(0, service.get(id).replyCount());
        final var ex = assertThrows(ApiException.class,
                () -> service.replyAsAdmin(ADMIN.keycloakUserId(), "999999999", stream("{\"body\":\"hi\",\"clientKey\":\"clientkey017\"}")));
        assertEquals(ApiErrorCode.RESOURCE_NOT_FOUND, ex.errorCode());
    }

    private ApiErrorCode apiError(final Runnable action) {
        try {
            action.run();
        } catch (final ApiException ex) {
            return ex.errorCode();
        }
        throw new AssertionError("expected ApiException");
    }

    private static ByteArrayInputStream stream(final String body) {
        return new ByteArrayInputStream(body.getBytes(StandardCharsets.UTF_8));
    }
}
