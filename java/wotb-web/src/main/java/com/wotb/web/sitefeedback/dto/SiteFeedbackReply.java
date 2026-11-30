package com.wotb.web.sitefeedback.dto;

import java.time.Instant;

/** 线程内一条回复；authorDisplay 是作者侧展示名快照，管理员侧由前端本地化渲染。 */
public record SiteFeedbackReply(String id, SiteFeedbackReplyAuthorRole authorRole, String authorDisplay,
        String body, Instant createdAt) {
}
