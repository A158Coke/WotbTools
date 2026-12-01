package com.wotb.web.sitefeedback.dto;

import java.time.Instant;
import java.util.List;

/** 管理员视角详情；replies 按 id 升序，unreadAuthorReplies 相对 admin_last_read_at。字段顺序即 wire 字段顺序。 */
public record SiteFeedbackRecord(String id, List<SiteFeedbackReason> reasonCodes, String feedbackText,
        String pageView, Instant createdAt, SiteFeedbackStatus status, boolean hasAuthor, String authorUsername,
        String authorDisplayName, int replyCount, int unreadAuthorReplies, List<SiteFeedbackReply> replies) {
}
