package com.wotb.web.sitefeedback.dto;

import java.util.List;

public record MySiteFeedbackPage(List<MySiteFeedbackListItem> items, int page, int size, long totalItems,
        long totalPages, boolean hasMore) {
}
