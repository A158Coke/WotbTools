package com.wotb.web.sitefeedback.service;

import com.wotb.web.sitefeedback.dto.MySiteFeedbackPage;
import com.wotb.web.sitefeedback.dto.MySiteFeedbackThread;
import com.wotb.web.sitefeedback.dto.SiteFeedbackAuthor;
import com.wotb.web.sitefeedback.dto.SiteFeedbackCreated;
import com.wotb.web.sitefeedback.dto.SiteFeedbackPage;
import com.wotb.web.sitefeedback.dto.SiteFeedbackReason;
import com.wotb.web.sitefeedback.dto.SiteFeedbackRecord;
import com.wotb.web.sitefeedback.dto.SiteFeedbackReply;
import com.wotb.web.sitefeedback.dto.SiteFeedbackReplyAuthorRole;
import com.wotb.web.sitefeedback.dto.SiteFeedbackStatus;
import com.wotb.web.sitefeedback.dto.SiteFeedbackUnreadCount;
import com.wotb.web.sitefeedback.repository.SiteFeedbackRepository;
import com.wotb.web.util.apierror.ApiErrorCode;
import com.wotb.web.util.apierror.ApiException;
import com.wotb.web.util.text.UserText;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.Set;
import java.util.regex.Pattern;

@Service
public class SiteFeedbackService {
    private static final Set<String> FIELDS = Set.of("reasonCodes", "feedbackText", "pageView");
    private static final Set<String> REPLY_FIELDS = Set.of("body", "clientKey");
    private static final Pattern PAGE_VIEW = Pattern.compile("[a-z0-9-]{1,64}");
    /** 客户端幂等键：发送方生成，重试时必须复用；按 (feedback, role, sender, key) 唯一。 */
    private static final Pattern CLIENT_KEY = Pattern.compile("[A-Za-z0-9_-]{8,64}");
    private static final int MAX_REQUEST_BYTES = 64 * 1024;
    private static final JsonMapper JSON = JsonMapper.builder()
            .enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS)
            .enable(DeserializationFeature.FAIL_ON_READING_DUP_TREE_KEY).build();
    private final SiteFeedbackRepository repository;

    public SiteFeedbackService(final SiteFeedbackRepository repository) { this.repository = repository; }

    public SiteFeedbackCreated createFromStream(final InputStream input, final SiteFeedbackAuthor author) {
        return create(parseBody(input), author);
    }

    public SiteFeedbackCreated create(final JsonNode body, final SiteFeedbackAuthor author) {
        require(body != null && body.isObject());
        body.propertyNames().forEach(name -> require(FIELDS.contains(name)));
        final var codes = body.get("reasonCodes");
        require(codes != null && codes.isArray() && codes.size() <= SiteFeedbackReason.values().length);
        final var reasons = new ArrayList<SiteFeedbackReason>();
        for (final var value : codes) {
            require(value.isString());
            try { reasons.add(SiteFeedbackReason.valueOf(value.asString())); }
            catch (final IllegalArgumentException ex) { throw invalid(); }
        }
        require(new HashSet<>(reasons).size() == reasons.size());
        final String feedback = text(body.get("feedbackText"));
        final String pageView = pageView(body.get("pageView"));
        require(!reasons.isEmpty() || UserText.hasText(feedback));
        try { return repository.insert(reasons, UserText.hasText(feedback) ? feedback : null, pageView, author); }
        catch (final RuntimeException ex) { throw new ApiException(ApiErrorCode.INTERNAL_ERROR); }
    }

    /** 作者回复：状态回到 PENDING。读位置只由显式已读端点按「已看到的回复」推进，回复本身不代读。 */
    @Transactional
    public SiteFeedbackReply replyAsAuthor(final String keycloakUserId, final String username,
            final String displayName, final String rawId, final InputStream input) {
        final long id = id(rawId);
        final ReplyInput reply = reply(parseBody(input));
        try {
            // FOR UPDATE：与同一反馈的其他回复/状态更新串行，保证回复 id 顺序即事务提交顺序。
            if (!repository.lockOwnedFeedback(id, keycloakUserId)) { throw notFound(); }
            final var created = repository.insertReply(id, SiteFeedbackReplyAuthorRole.AUTHOR,
                    keycloakUserId, display(username, displayName), reply.body(), reply.clientKey());
            // 幂等回放不得再次推进状态（期间管理员可能已回复/手动关闭）
            if (created.created()) repository.updateStatus(id, SiteFeedbackStatus.PENDING);
            return created.reply();
        } catch (final ApiException ex) { throw ex; }
        catch (final RuntimeException ex) { throw new ApiException(ApiErrorCode.INTERNAL_ERROR); }
    }

    /** 管理员回复：历史匿名行不可回复；状态推进到 REPLIED。读位置同样只由显式已读端点推进。 */
    @Transactional
    public SiteFeedbackReply replyAsAdmin(final String keycloakUserId, final String rawId, final InputStream input) {
        final long id = id(rawId);
        final ReplyInput reply = reply(parseBody(input));
        try {
            final boolean hasAuthor = repository.lockFeedbackForAdmin(id).orElseThrow(SiteFeedbackService::notFound);
            if (!hasAuthor) { throw invalid(); }
            final var created = repository.insertReply(id, SiteFeedbackReplyAuthorRole.ADMIN, keycloakUserId, null,
                    reply.body(), reply.clientKey());
            if (created.created()) repository.updateStatus(id, SiteFeedbackStatus.REPLIED);
            return created.reply();
        } catch (final ApiException ex) { throw ex; }
        catch (final RuntimeException ex) { throw new ApiException(ApiErrorCode.INTERNAL_ERROR); }
    }

    /** 作者已读：读位置单调推进到指定管理员回复（其后新到的回复保持未读）；reply 必须属于寻址的反馈。 */
    public void markMineRead(final String keycloakUserId, final String rawId, final InputStream input) {
        final long feedbackId = id(rawId);
        final long lastReplyId = readPosition(parseBody(input));
        try { if (!repository.markAuthorRead(keycloakUserId, feedbackId, lastReplyId)) { throw notFound(); } }
        catch (final ApiException ex) { throw ex; }
        catch (final RuntimeException ex) { throw new ApiException(ApiErrorCode.INTERNAL_ERROR); }
    }

    public void markAdminRead(final String rawId, final InputStream input) {
        final long feedbackId = id(rawId);
        final long lastReplyId = readPosition(parseBody(input));
        try { if (!repository.markAdminRead(feedbackId, lastReplyId)) { throw notFound(); } }
        catch (final ApiException ex) { throw ex; }
        catch (final RuntimeException ex) { throw new ApiException(ApiErrorCode.INTERNAL_ERROR); }
    }

    public MySiteFeedbackThread myThread(final String keycloakUserId, final String rawId) {
        final long id = id(rawId);
        try { return repository.findOwnedThread(id, keycloakUserId).orElseThrow(() -> notFound()); }
        catch (final ApiException ex) { throw ex; }
        catch (final RuntimeException ex) { throw new ApiException(ApiErrorCode.INTERNAL_ERROR); }
    }

    public MySiteFeedbackPage listMine(final String keycloakUserId, final int page, final int size) {
        return listMine(keycloakUserId, page, size, null);
    }

    /** beforeId 非空时按稳定 id 游标翻页（忽略 OFFSET），见 repository.listOwned。 */
    public MySiteFeedbackPage listMine(final String keycloakUserId, final int page, final int size, final Long beforeId) {
        require(page >= 0 && size >= 1 && size <= 100 && (beforeId == null || beforeId >= 1));
        try { return repository.listOwned(keycloakUserId, page, size, beforeId); }
        catch (final RuntimeException ex) { throw new ApiException(ApiErrorCode.INTERNAL_ERROR); }
    }

    public SiteFeedbackUnreadCount myUnreadCount(final String keycloakUserId) {
        try { return new SiteFeedbackUnreadCount(repository.countUnreadByAuthor(keycloakUserId)); }
        catch (final RuntimeException ex) { throw new ApiException(ApiErrorCode.INTERNAL_ERROR); }
    }

    public void updateStatus(final String rawId, final InputStream input) {
        final long id = id(rawId);
        final JsonNode body = parseBody(input);
        require(body != null && body.isObject());
        body.propertyNames().forEach(name -> require("status".equals(name)));
        final var value = body.get("status");
        require(value != null && value.isString());
        final SiteFeedbackStatus status;
        try { status = SiteFeedbackStatus.from(value.asString()); }
        catch (final IllegalArgumentException ex) { throw invalid(); }
        try { if (!repository.updateStatus(id, status)) { throw notFound(); } }
        catch (final ApiException ex) { throw ex; }
        catch (final RuntimeException ex) { throw new ApiException(ApiErrorCode.INTERNAL_ERROR); }
    }

    public SiteFeedbackPage list(final int page, final int size, final String rawReason) {
        require(page >= 0 && size >= 1 && size <= 100);
        SiteFeedbackReason reason = null;
        if (rawReason != null) {
            try { reason = SiteFeedbackReason.valueOf(rawReason); }
            catch (final IllegalArgumentException ex) { throw invalid(); }
        }
        try { return repository.list(page, size, reason); }
        catch (final RuntimeException ex) { throw new ApiException(ApiErrorCode.INTERNAL_ERROR); }
    }

    public SiteFeedbackRecord get(final String rawId) {
        final long id = id(rawId);
        try { return repository.find(id).orElseThrow(SiteFeedbackService::notFound); }
        catch (final ApiException ex) { throw ex; }
        catch (final RuntimeException ex) { throw new ApiException(ApiErrorCode.INTERNAL_ERROR); }
    }

    public void delete(final String rawId) {
        final long id = id(rawId);
        try { if (!repository.delete(id)) { throw notFound(); } }
        catch (final ApiException ex) { throw ex; }
        catch (final RuntimeException ex) { throw new ApiException(ApiErrorCode.INTERNAL_ERROR); }
    }

    private JsonNode parseBody(final InputStream input) {
        final JsonNode body;
        try {
            final byte[] bytes = input.readNBytes(MAX_REQUEST_BYTES + 1);
            require(bytes.length <= MAX_REQUEST_BYTES);
            body = JSON.readTree(bytes);
        } catch (final IOException | tools.jackson.core.JacksonException ex) {
            throw invalid();
        }
        return body;
    }

    /** 回复请求：body/clientKey 两字段；正文非空白、可入库、≤4000；key 为发送方生成的幂等键。 */
    private static ReplyInput reply(final JsonNode body) {
        require(body != null && body.isObject());
        body.propertyNames().forEach(name -> require(REPLY_FIELDS.contains(name)));
        final var value = body.get("body");
        require(value != null && value.isString() && UserText.hasText(value.asString())
                && UserText.isStorable(value.asString(), 4000));
        final var key = body.get("clientKey");
        require(key != null && key.isString() && CLIENT_KEY.matcher(key.asString()).matches());
        return new ReplyInput(value.asString(), key.asString());
    }

    private record ReplyInput(String body, String clientKey) {
    }

    /** 读位置请求体：仅允许 lastReplyId 字段，格式同反馈 id。 */
    private static long readPosition(final JsonNode body) {
        require(body != null && body.isObject());
        body.propertyNames().forEach(name -> require("lastReplyId".equals(name)));
        final var value = body.get("lastReplyId");
        require(value != null && value.isString());
        return id(value.asString());
    }

    private static String display(final String username, final String displayName) {
        return UserText.hasText(displayName) ? displayName : username;
    }

    private static long id(final String value) {
        require(value != null && value.matches("[1-9][0-9]*"));
        try { return Long.parseLong(value); }
        catch (final NumberFormatException ex) { throw invalid(); }
    }

    private static String text(final JsonNode node) {
        if (node == null || node.isNull()) { return null; }
        require(node.isString());
        final String value = node.asString();
        require(UserText.isStorable(value, 4000));
        return value;
    }

    private static String pageView(final JsonNode node) {
        if (node == null || node.isNull()) { return null; }
        require(node.isString() && PAGE_VIEW.matcher(node.asString()).matches());
        return node.asString();
    }

    private static void require(final boolean valid) { if (!valid) { throw invalid(); } }
    private static ApiException invalid() { return new ApiException(ApiErrorCode.INVALID_REQUEST); }
    private static ApiException notFound() { return new ApiException(ApiErrorCode.RESOURCE_NOT_FOUND); }
}
