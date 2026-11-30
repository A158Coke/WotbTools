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
    /** 管理员行投影：身份快照、总回复数、相对 admin_last_read_at 的未读作者回复数。 */
    private static final String ADMIN_ROW = """
            SELECT f.id, f.reason_codes, f.feedback_text, f.page_view, f.created_at, f.status,
                   (f.author_keycloak_user_id IS NOT NULL) AS has_author,
                   f.author_username, f.author_display_name,
                   (SELECT count(*) FROM site_feedback_reply r WHERE r.feedback_id = f.id) AS reply_count,
                   (SELECT count(*) FROM site_feedback_reply r WHERE r.feedback_id = f.id AND r.author_role = 'AUTHOR'
                      AND (f.admin_last_read_at IS NULL OR r.created_at > f.admin_last_read_at)) AS unread_author_replies
            FROM site_feedback f
            """;
    /** 作者行投影：总回复数、相对 author_last_read_at 的未读管理员回复数。 */
    private static final String AUTHOR_ROW = """
            SELECT f.id, f.reason_codes, f.feedback_text, f.page_view, f.created_at, f.status,
                   (SELECT count(*) FROM site_feedback_reply r WHERE r.feedback_id = f.id) AS reply_count,
                   (SELECT count(*) FROM site_feedback_reply r WHERE r.feedback_id = f.id AND r.author_role = 'ADMIN'
                      AND (f.author_last_read_at IS NULL OR r.created_at > f.author_last_read_at)) AS unread_count
            FROM site_feedback f
            """;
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
        return jdbc.query(ADMIN_ROW + " WHERE f.id = ?", (rs, row) -> new SiteFeedbackRecord(
                Long.toString(rs.getLong("id")), reasons(rs), rs.getString("feedback_text"),
                rs.getString("page_view"), rs.getObject("created_at", OffsetDateTime.class).toInstant(),
                SiteFeedbackStatus.valueOf(rs.getString("status")), rs.getBoolean("has_author"),
                rs.getString("author_username"), rs.getString("author_display_name"),
                rs.getInt("reply_count"), rs.getInt("unread_author_replies"), replies(id)),
                id).stream().findFirst();
    }

    public Optional<MySiteFeedbackThread> findOwnedThread(final long id, final String keycloakUserId) {
        return jdbc.query(AUTHOR_ROW + " WHERE f.id = ? AND f.author_keycloak_user_id = ?",
                (rs, row) -> new MySiteFeedbackThread(Long.toString(rs.getLong("id")), reasons(rs),
                        rs.getString("feedback_text"), rs.getString("page_view"),
                        rs.getObject("created_at", OffsetDateTime.class).toInstant(),
                        SiteFeedbackStatus.valueOf(rs.getString("status")), replies(id), rs.getInt("unread_count")),
                id, keycloakUserId).stream().findFirst();
    }

    public MySiteFeedbackPage listOwned(final String keycloakUserId, final int page, final int size) {
        final Long count = jdbc.queryForObject(
                "SELECT count(*) FROM site_feedback WHERE author_keycloak_user_id = ?", Long.class, keycloakUserId);
        final List<MySiteFeedbackListItem> items = jdbc.query(AUTHOR_ROW
                        + " WHERE f.author_keycloak_user_id = ? ORDER BY f.created_at DESC, f.id DESC LIMIT ? OFFSET ?",
                (rs, row) -> new MySiteFeedbackListItem(Long.toString(rs.getLong("id")), reasons(rs),
                        rs.getString("feedback_text"), rs.getString("page_view"),
                        rs.getObject("created_at", OffsetDateTime.class).toInstant(),
                        SiteFeedbackStatus.valueOf(rs.getString("status")), rs.getInt("reply_count"),
                        rs.getInt("unread_count")), keycloakUserId, size, (long) page * size);
        final long total = count == null ? 0 : count;
        return new MySiteFeedbackPage(items, page, size, total, (total + size - 1) / size);
    }

    public long countUnreadByAuthor(final String keycloakUserId) {
        final Long count = jdbc.queryForObject("""
                SELECT count(*) FROM site_feedback_reply r JOIN site_feedback f ON f.id = r.feedback_id
                WHERE f.author_keycloak_user_id = ? AND r.author_role = 'ADMIN'
                  AND (f.author_last_read_at IS NULL OR r.created_at > f.author_last_read_at)
                """, Long.class, keycloakUserId);
        return count == null ? 0 : count;
    }

    public SiteFeedbackReply insertReply(final long feedbackId, final SiteFeedbackReplyAuthorRole authorRole,
            final String keycloakUserId, final String authorDisplay, final String body) {
        return jdbc.queryForObject("""
                INSERT INTO site_feedback_reply (feedback_id, author_role, author_keycloak_user_id, author_display, body)
                VALUES (?, ?, ?, ?, ?) RETURNING id, created_at
                """, (rs, row) -> new SiteFeedbackReply(Long.toString(rs.getLong("id")), authorRole, authorDisplay,
                body, rs.getObject("created_at", OffsetDateTime.class).toInstant()),
                feedbackId, authorRole.name(), keycloakUserId, authorDisplay, body);
    }

    public boolean markAuthorRead(final long id, final String keycloakUserId) {
        return jdbc.update("UPDATE site_feedback SET author_last_read_at = CURRENT_TIMESTAMP"
                + " WHERE id = ? AND author_keycloak_user_id = ?", id, keycloakUserId) != 0;
    }

    public boolean markAdminRead(final long id) {
        return jdbc.update("UPDATE site_feedback SET admin_last_read_at = CURRENT_TIMESTAMP WHERE id = ?", id) != 0;
    }

    public boolean updateStatus(final long id, final SiteFeedbackStatus status) {
        return jdbc.update("UPDATE site_feedback SET status = ? WHERE id = ?", status.name(), id) != 0;
    }

    public boolean delete(final long id) {
        return jdbc.update("DELETE FROM site_feedback WHERE id = ?", id) != 0;
    }

    private List<SiteFeedbackReply> replies(final long feedbackId) {
        return jdbc.query("SELECT id, author_role, author_display, body, created_at FROM site_feedback_reply"
                        + " WHERE feedback_id = ? ORDER BY id",
                (rs, row) -> new SiteFeedbackReply(Long.toString(rs.getLong("id")),
                        SiteFeedbackReplyAuthorRole.valueOf(rs.getString("author_role")), rs.getString("author_display"),
                        rs.getString("body"), rs.getObject("created_at", OffsetDateTime.class).toInstant()),
                feedbackId);
    }

    private static List<SiteFeedbackReason> reasons(final ResultSet rs) throws SQLException {
        final var node = JSON.readTree(rs.getString("reason_codes"));
        final var result = new ArrayList<SiteFeedbackReason>();
        node.forEach(item -> result.add(SiteFeedbackReason.valueOf(item.asString())));
        return List.copyOf(result);
    }
}
