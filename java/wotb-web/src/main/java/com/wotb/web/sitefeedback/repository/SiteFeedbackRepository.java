package com.wotb.web.sitefeedback.repository;

import com.wotb.web.sitefeedback.dto.MySiteFeedbackListItem;
import com.wotb.web.sitefeedback.dto.MySiteFeedbackPage;
import com.wotb.web.sitefeedback.dto.MySiteFeedbackThread;
import com.wotb.web.sitefeedback.dto.SiteFeedbackAuthor;
import com.wotb.web.sitefeedback.dto.SiteFeedbackCreated;
import com.wotb.web.sitefeedback.dto.SiteFeedbackListItem;
import com.wotb.web.sitefeedback.dto.SiteFeedbackPage;
import com.wotb.web.sitefeedback.dto.SiteFeedbackReason;
import com.wotb.web.sitefeedback.dto.SiteFeedbackRecord;
import com.wotb.web.sitefeedback.dto.SiteFeedbackReply;
import com.wotb.web.sitefeedback.dto.SiteFeedbackReplyAuthorRole;
import com.wotb.web.sitefeedback.dto.SiteFeedbackStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;
import tools.jackson.databind.json.JsonMapper;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;

@Repository
public class SiteFeedbackRepository {
    private static final JsonMapper JSON = JsonMapper.builder().build();
    /** 管理员行投影列：身份快照、总回复数、未读作者回复数（回复 id 单调对应插入顺序，与读位置比较）。 */
    private static final String ADMIN_COLUMNS = """
            f.id, f.reason_codes, f.feedback_text, f.page_view, f.created_at, f.status,
            (f.author_keycloak_user_id IS NOT NULL) AS has_author,
            f.author_username, f.author_display_name,
            (SELECT count(*) FROM site_feedback_reply r WHERE r.feedback_id = f.id) AS reply_count,
            (SELECT count(*) FROM site_feedback_reply r WHERE r.feedback_id = f.id AND r.author_role = 'AUTHOR'
               AND r.id > COALESCE(f.admin_last_read_id, 0)) AS unread_author_replies
            """;
    /** 作者行投影列：总回复数、未读管理员回复数（按回复 id 与读位置比较）。 */
    private static final String AUTHOR_COLUMNS = """
            f.id, f.reason_codes, f.feedback_text, f.page_view, f.created_at, f.status,
            (SELECT count(*) FROM site_feedback_reply r WHERE r.feedback_id = f.id) AS reply_count,
            (SELECT count(*) FROM site_feedback_reply r WHERE r.feedback_id = f.id AND r.author_role = 'ADMIN'
               AND r.id > COALESCE(f.author_last_read_id, 0)) AS unread_count
            """;
    /** 回复列表在同一语句内聚合：详情的状态/计数与 replies 必须来自同一快照，不拆成第二条 SQL。 */
    private static final String REPLIES_AGG = """
            COALESCE((SELECT json_agg(json_build_object(
                    'id', r.id::text, 'authorRole', r.author_role, 'authorDisplay', r.author_display,
                    'body', r.body, 'createdAt', r.created_at) ORDER BY r.id)
                FROM site_feedback_reply r WHERE r.feedback_id = f.id), '[]'::json) AS replies
            """;
    private static final String ADMIN_ROW = "SELECT " + ADMIN_COLUMNS + " FROM site_feedback f\n";
    private static final String AUTHOR_ROW = "SELECT " + AUTHOR_COLUMNS + " FROM site_feedback f\n";
    private static final String ADMIN_DETAIL = "SELECT " + ADMIN_COLUMNS + ",\n" + REPLIES_AGG + " FROM site_feedback f\n";
    private static final String AUTHOR_DETAIL = "SELECT " + AUTHOR_COLUMNS + ",\n" + REPLIES_AGG + " FROM site_feedback f\n";
    private final JdbcTemplate jdbc;

    public SiteFeedbackRepository(final JdbcTemplate jdbc) { this.jdbc = jdbc; }

    public SiteFeedbackCreated insert(final List<SiteFeedbackReason> reasons, final String feedback,
            final String pageView, final SiteFeedbackAuthor author) {
        return jdbc.queryForObject("""
                INSERT INTO site_feedback (reason_codes, feedback_text, page_view,
                        author_keycloak_user_id, author_username, author_display_name)
                VALUES (CAST(? AS jsonb), ?, ?, ?, ?, ?) RETURNING id, created_at
                """, (rs, row) -> new SiteFeedbackCreated(Long.toString(rs.getLong("id")),
                rs.getObject("created_at", OffsetDateTime.class).toInstant()),
                JSON.writeValueAsString(reasons), feedback, pageView,
                author == null ? null : author.keycloakUserId(),
                author == null ? null : author.username(),
                author == null ? null : author.displayName());
    }

    public SiteFeedbackPage list(final int page, final int size, final SiteFeedbackReason reason) {
        final String countFilter = reason == null ? "" : " WHERE reason_codes @> CAST(? AS jsonb)";
        final String rowFilter = reason == null ? "" : " WHERE f.reason_codes @> CAST(? AS jsonb)";
        final Object[] args = reason == null ? new Object[0] : new Object[]{JSON.writeValueAsString(List.of(reason))};
        final Long count = jdbc.queryForObject("SELECT count(*) FROM site_feedback" + countFilter, Long.class, args);
        final var queryArgs = new ArrayList<>(List.of(args));
        queryArgs.add(size);
        queryArgs.add((long) page * size);
        final List<SiteFeedbackListItem> items = jdbc.query(
                ADMIN_ROW + rowFilter + " ORDER BY f.created_at DESC, f.id DESC LIMIT ? OFFSET ?",
                (rs, row) -> new SiteFeedbackListItem(Long.toString(rs.getLong("id")), reasons(rs),
                        rs.getString("feedback_text"), rs.getString("page_view"),
                        rs.getObject("created_at", OffsetDateTime.class).toInstant(),
                        SiteFeedbackStatus.valueOf(rs.getString("status")), rs.getBoolean("has_author"),
                        rs.getString("author_username"), rs.getString("author_display_name"),
                        rs.getInt("reply_count"), rs.getInt("unread_author_replies")), queryArgs.toArray());
        final long total = count == null ? 0 : count;
        return new SiteFeedbackPage(items, page, size, total, (total + size - 1) / size);
    }

    public Optional<SiteFeedbackRecord> find(final long id) {
        return jdbc.query(ADMIN_DETAIL + " WHERE f.id = ?", (rs, row) -> new SiteFeedbackRecord(
                Long.toString(rs.getLong("id")), reasons(rs), rs.getString("feedback_text"),
                rs.getString("page_view"), rs.getObject("created_at", OffsetDateTime.class).toInstant(),
                SiteFeedbackStatus.valueOf(rs.getString("status")), rs.getBoolean("has_author"),
                rs.getString("author_username"), rs.getString("author_display_name"),
                rs.getInt("reply_count"), rs.getInt("unread_author_replies"), replies(rs.getString("replies"))),
                id).stream().findFirst();
    }

    public Optional<MySiteFeedbackThread> findOwnedThread(final long id, final String keycloakUserId) {
        return jdbc.query(AUTHOR_DETAIL + " WHERE f.id = ? AND f.author_keycloak_user_id = ?",
                (rs, row) -> new MySiteFeedbackThread(Long.toString(rs.getLong("id")), reasons(rs),
                        rs.getString("feedback_text"), rs.getString("page_view"),
                        rs.getObject("created_at", OffsetDateTime.class).toInstant(),
                        SiteFeedbackStatus.valueOf(rs.getString("status")), replies(rs.getString("replies")),
                        rs.getInt("unread_count")),
                id, keycloakUserId).stream().findFirst();
    }

    public MySiteFeedbackPage listOwned(final String keycloakUserId, final int page, final int size) {
        return listOwned(keycloakUserId, page, size, null);
    }

    /**
     * 作者侧列表。beforeId 非空时按 id 游标翻页（id 是插入顺序的权威标识）：
     * 新插入的更高 id 不会移动既有页边界，删除也不会把后续行前移，因此翻页可安全拼接；
     * beforeId 为空时保留 page/size 的 OFFSET 语义供首屏与刷新使用。
     */
    public MySiteFeedbackPage listOwned(final String keycloakUserId, final int page, final int size, final Long beforeId) {
        final Long count = jdbc.queryForObject(
                "SELECT count(*) FROM site_feedback WHERE author_keycloak_user_id = ?", Long.class, keycloakUserId);
        final List<MySiteFeedbackListItem> fetched;
        if (beforeId == null) {
            fetched = jdbc.query(AUTHOR_ROW
                            + " WHERE f.author_keycloak_user_id = ? ORDER BY f.id DESC LIMIT ? OFFSET ?",
                    (rs, row) -> new MySiteFeedbackListItem(Long.toString(rs.getLong("id")), reasons(rs),
                            rs.getString("feedback_text"), rs.getString("page_view"),
                            rs.getObject("created_at", OffsetDateTime.class).toInstant(),
                            SiteFeedbackStatus.valueOf(rs.getString("status")), rs.getInt("reply_count"),
                            rs.getInt("unread_count")), keycloakUserId, size + 1, (long) page * size);
        } else {
            fetched = jdbc.query(AUTHOR_ROW
                            + " WHERE f.author_keycloak_user_id = ? AND f.id < ? ORDER BY f.id DESC LIMIT ?",
                    (rs, row) -> new MySiteFeedbackListItem(Long.toString(rs.getLong("id")), reasons(rs),
                            rs.getString("feedback_text"), rs.getString("page_view"),
                            rs.getObject("created_at", OffsetDateTime.class).toInstant(),
                            SiteFeedbackStatus.valueOf(rs.getString("status")), rs.getInt("reply_count"),
                            rs.getInt("unread_count")), keycloakUserId, beforeId, size + 1);
        }
        // hasMore 由实际取到的行数判定（多取一条）：删除已加载行会让全库 count/totalPages 变小，
        // 不能用它决定游标是否还有下一页。
        final boolean hasMore = fetched.size() > size;
        final List<MySiteFeedbackListItem> items = hasMore ? List.copyOf(fetched.subList(0, size)) : fetched;
        final long total = count == null ? 0 : count;
        return new MySiteFeedbackPage(items, page, size, total, (total + size - 1) / size, hasMore);
    }

    public long countUnreadByAuthor(final String keycloakUserId) {
        final Long count = jdbc.queryForObject("""
                SELECT count(*) FROM site_feedback_reply r JOIN site_feedback f ON f.id = r.feedback_id
                WHERE f.author_keycloak_user_id = ? AND r.author_role = 'ADMIN'
                  AND r.id > COALESCE(f.author_last_read_id, 0)
                """, Long.class, keycloakUserId);
        return count == null ? 0 : count;
    }

    /** 插入结果：created=false 表示 clientKey 幂等回放（返回已存在的原回复，调用方不得再推进状态）。 */
    public record ReplyInsertResult(SiteFeedbackReply reply, boolean created) {
    }

    public ReplyInsertResult insertReply(final long feedbackId, final SiteFeedbackReplyAuthorRole authorRole,
            final String keycloakUserId, final String authorDisplay, final String body, final String clientKey) {
        final var inserted = jdbc.query("""
                INSERT INTO site_feedback_reply
                        (feedback_id, author_role, author_keycloak_user_id, author_display, body, client_key)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT (feedback_id, author_role, author_keycloak_user_id, client_key) DO NOTHING
                RETURNING id, created_at
                """, (rs, row) -> new SiteFeedbackReply(Long.toString(rs.getLong("id")), authorRole, authorDisplay,
                body, rs.getObject("created_at", OffsetDateTime.class).toInstant()),
                feedbackId, authorRole.name(), keycloakUserId, authorDisplay, body, clientKey)
                .stream().findFirst();
        if (inserted.isPresent()) return new ReplyInsertResult(inserted.get(), true);
        // 幂等重试：同一发送方用同一 clientKey 再次提交（可能 201 丢失）→ 返回已存在的原回复
        final var existing = jdbc.queryForObject("""
                SELECT id, author_display, body, created_at FROM site_feedback_reply
                WHERE feedback_id = ? AND author_role = ? AND author_keycloak_user_id = ? AND client_key = ?
                """, (rs, row) -> new SiteFeedbackReply(Long.toString(rs.getLong("id")), authorRole,
                rs.getString("author_display"), rs.getString("body"),
                rs.getObject("created_at", OffsetDateTime.class).toInstant()),
                feedbackId, authorRole.name(), keycloakUserId, clientKey);
        return new ReplyInsertResult(existing, false);
    }

    /** 读位置单调推进到指定管理员回复的 id；reply 必须属于该反馈、是对方角色，作者侧还要求属于本人，否则 0 行。 */
    public boolean markAuthorRead(final String keycloakUserId, final long feedbackId, final long lastReplyId) {
        return jdbc.update("""
                UPDATE site_feedback f SET author_last_read_id = GREATEST(COALESCE(f.author_last_read_id, 0), r.id)
                FROM site_feedback_reply r
                WHERE r.id = ? AND r.feedback_id = f.id AND f.id = ? AND f.author_keycloak_user_id = ?
                  AND r.author_role = 'ADMIN'
                """, lastReplyId, feedbackId, keycloakUserId) != 0;
    }

    public boolean markAdminRead(final long feedbackId, final long lastReplyId) {
        return jdbc.update("""
                UPDATE site_feedback f SET admin_last_read_id = GREATEST(COALESCE(f.admin_last_read_id, 0), r.id)
                FROM site_feedback_reply r
                WHERE r.id = ? AND r.feedback_id = f.id AND f.id = ?
                  AND r.author_role = 'AUTHOR'
                """, lastReplyId, feedbackId) != 0;
    }

    /** 回复事务串行化：锁住自己的反馈行，使同一反馈的回复插入与状态更新按加锁顺序进行。 */
    public boolean lockOwnedFeedback(final long feedbackId, final String keycloakUserId) {
        return !jdbc.query("SELECT id FROM site_feedback WHERE id = ? AND author_keycloak_user_id = ? FOR UPDATE",
                (rs, row) -> rs.getLong("id"), feedbackId, keycloakUserId).isEmpty();
    }

    /** 锁住反馈行供管理员回复；Optional.empty=反馈不存在，值=false 表示历史匿名行（不可回复）。 */
    public Optional<Boolean> lockFeedbackForAdmin(final long feedbackId) {
        return jdbc.query("SELECT (author_keycloak_user_id IS NOT NULL) AS has_author FROM site_feedback WHERE id = ? FOR UPDATE",
                (rs, row) -> rs.getBoolean("has_author"), feedbackId).stream().findFirst();
    }

    public boolean updateStatus(final long id, final SiteFeedbackStatus status) {
        return jdbc.update("UPDATE site_feedback SET status = ? WHERE id = ?", status.name(), id) != 0;
    }

    public boolean delete(final long id) {
        return jdbc.update("DELETE FROM site_feedback WHERE id = ?", id) != 0;
    }

    /** 解析同语句聚合出的 replies JSON（createdAt 由 Postgres 以 ISO-8601 偏移格式输出）。 */
    private static List<SiteFeedbackReply> replies(final String json) {
        final var node = JSON.readTree(json);
        final var result = new ArrayList<SiteFeedbackReply>();
        node.forEach(item -> result.add(new SiteFeedbackReply(
                item.get("id").asString(),
                SiteFeedbackReplyAuthorRole.valueOf(item.get("authorRole").asString()),
                item.get("authorDisplay").isNull() ? null : item.get("authorDisplay").asString(),
                item.get("body").asString(),
                OffsetDateTime.parse(item.get("createdAt").asString()).toInstant())));
        return List.copyOf(result);
    }

    private static List<SiteFeedbackReason> reasons(final ResultSet rs) throws SQLException {
        final var node = JSON.readTree(rs.getString("reason_codes"));
        final var result = new ArrayList<SiteFeedbackReason>();
        node.forEach(item -> result.add(SiteFeedbackReason.valueOf(item.asString())));
        return List.copyOf(result);
    }
}
