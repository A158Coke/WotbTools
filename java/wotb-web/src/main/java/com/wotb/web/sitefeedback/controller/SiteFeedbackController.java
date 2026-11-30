package com.wotb.web.sitefeedback.controller;

import com.wotb.web.config.ApiPaths;
import com.wotb.web.sitefeedback.dto.MySiteFeedbackPage;
import com.wotb.web.sitefeedback.dto.MySiteFeedbackThread;
import com.wotb.web.sitefeedback.dto.SiteFeedbackAuthor;
import com.wotb.web.sitefeedback.dto.SiteFeedbackCreated;
import com.wotb.web.sitefeedback.dto.SiteFeedbackPage;
import com.wotb.web.sitefeedback.dto.SiteFeedbackReply;
import com.wotb.web.sitefeedback.dto.SiteFeedbackUnreadCount;
import com.wotb.web.sitefeedback.dto.SiteFeedbackRecord;
import com.wotb.web.sitefeedback.service.SiteFeedbackService;
import com.wotb.web.util.JwtUtil;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import java.io.IOException;

@RestController
public class SiteFeedbackController {
    private final SiteFeedbackService service;
    public SiteFeedbackController(final SiteFeedbackService service) { this.service = service; }

    @PostMapping(value = ApiPaths.SITE_FEEDBACK, consumes = "application/json")
    public ResponseEntity<SiteFeedbackCreated> create(final HttpServletRequest request) throws IOException {
        final var author = new SiteFeedbackAuthor(JwtUtil.requireUserId(), JwtUtil.currentUsername(),
                JwtUtil.currentDisplayName());
        return ResponseEntity.status(HttpStatus.CREATED).body(service.createFromStream(request.getInputStream(), author));
    }

    // ---- 作者侧（/api/users/** 由 SecurityConfig 统一要求登录）----

    @GetMapping(ApiPaths.USERS_SITE_FEEDBACK)
    public MySiteFeedbackPage listMine(@RequestParam(name = "page", defaultValue = "0") final int page,
            @RequestParam(name = "size", defaultValue = "25") final int size,
            @RequestParam(name = "beforeId", required = false) final Long beforeId) {
        return service.listMine(JwtUtil.requireUserId(), page, size, beforeId);
    }

    @GetMapping(ApiPaths.USERS_SITE_FEEDBACK_UNREAD_COUNT)
    public SiteFeedbackUnreadCount myUnreadCount() {
        return service.myUnreadCount(JwtUtil.requireUserId());
    }

    @GetMapping(ApiPaths.USERS_SITE_FEEDBACK_ITEM)
    public MySiteFeedbackThread myThread(@PathVariable(name = "id") final String id) {
        return service.myThread(JwtUtil.requireUserId(), id);
    }

    @PostMapping(value = ApiPaths.USERS_SITE_FEEDBACK_REPLIES, consumes = "application/json")
    public ResponseEntity<SiteFeedbackReply> replyAsAuthor(@PathVariable(name = "id") final String id,
            final HttpServletRequest request) throws IOException {
        final var created = service.replyAsAuthor(JwtUtil.requireUserId(), JwtUtil.currentUsername(),
                JwtUtil.currentDisplayName(), id, request.getInputStream());
        return ResponseEntity.status(HttpStatus.CREATED).body(created);
    }

    @PostMapping(value = ApiPaths.USERS_SITE_FEEDBACK_READ, consumes = "application/json")
    public ResponseEntity<Void> markMineRead(@PathVariable(name = "id") final String id,
            final HttpServletRequest request) throws IOException {
        service.markMineRead(JwtUtil.requireUserId(), id, request.getInputStream());
        return ResponseEntity.noContent().build();
    }

    // ---- 管理员侧 ----

    @GetMapping(ApiPaths.ADMIN_SITE_FEEDBACK)
    public SiteFeedbackPage list(@RequestParam(name = "page", defaultValue = "0") final int page,
            @RequestParam(name = "size", defaultValue = "25") final int size,
            @RequestParam(name = "reason", required = false) final String reason) {
        return service.list(page, size, reason);
    }

    @GetMapping(ApiPaths.ADMIN_SITE_FEEDBACK + "/{id}")
    public SiteFeedbackRecord detail(@PathVariable(name = "id") final String id) { return service.get(id); }

    @PostMapping(value = ApiPaths.ADMIN_SITE_FEEDBACK_REPLIES, consumes = "application/json")
    public ResponseEntity<SiteFeedbackReply> replyAsAdmin(@PathVariable(name = "id") final String id,
            final HttpServletRequest request) throws IOException {
        final var created = service.replyAsAdmin(JwtUtil.requireUserId(), id, request.getInputStream());
        return ResponseEntity.status(HttpStatus.CREATED).body(created);
    }

    @PostMapping(value = ApiPaths.ADMIN_SITE_FEEDBACK_READ, consumes = "application/json")
    public ResponseEntity<Void> markAdminRead(@PathVariable(name = "id") final String id,
            final HttpServletRequest request) throws IOException {
        service.markAdminRead(id, request.getInputStream());
        return ResponseEntity.noContent().build();
    }

    @PatchMapping(value = ApiPaths.ADMIN_SITE_FEEDBACK_STATUS, consumes = "application/json")
    public ResponseEntity<Void> updateStatus(@PathVariable(name = "id") final String id,
            final HttpServletRequest request) throws IOException {
        service.updateStatus(id, request.getInputStream());
        return ResponseEntity.noContent().build();
    }

    @DeleteMapping(ApiPaths.ADMIN_SITE_FEEDBACK + "/{id}")
    public ResponseEntity<Void> delete(@PathVariable(name = "id") final String id) {
        service.delete(id);
        return ResponseEntity.noContent().build();
    }
}
