package com.wotb.web.sitefeedback.dto;

import java.time.Instant;
import java.util.List;

/** 管理员视角条目；hasAuthor=false 的历史匿名行不可回复。字段顺序即 wire 字段顺序。 */
public record SiteFeedbackListItem(String id, List<SiteFeedbackReason> reasonCodes, String feedbackText,
        String pageView, Instant createdAt, SiteFeedbackStatus status, boolean hasAuthor, String authorUsername,
        String authorDisplayName, int replyCount, int unreadAuthorReplies) {
}
