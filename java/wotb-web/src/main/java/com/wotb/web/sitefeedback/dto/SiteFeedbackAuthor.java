package com.wotb.web.sitefeedback.dto;

/** 提交者身份快照，创建反馈与作者回复时从当前 JWT 取得。 */
public record SiteFeedbackAuthor(String keycloakUserId, String username, String displayName) {
}
