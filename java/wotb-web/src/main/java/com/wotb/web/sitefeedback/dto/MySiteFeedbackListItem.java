package com.wotb.web.sitefeedback.dto;

import java.time.Instant;
import java.util.List;

/** 作者视角的自己的反馈条目：replyCount 为全部回复数，unreadCount 为未读管理员回复数。 */
public record MySiteFeedbackListItem(String id, List<SiteFeedbackReason> reasonCodes, String feedbackText,
        String pageView, Instant createdAt, SiteFeedbackStatus status, int replyCount, int unreadCount) {
}
