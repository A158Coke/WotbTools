package com.wotb.web.sitefeedback.dto;

import java.time.Instant;
import java.util.List;

/** 作者视角的完整线程：反馈原文 + 全部回复 + 未读管理员回复数。 */
public record MySiteFeedbackThread(String id, List<SiteFeedbackReason> reasonCodes, String feedbackText,
        String pageView, Instant createdAt, SiteFeedbackStatus status, List<SiteFeedbackReply> replies,
        int unreadCount) {
}
