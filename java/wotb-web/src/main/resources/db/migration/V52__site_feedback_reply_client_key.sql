-- 客户端幂等键：网络在 201 返回前中断时，同一发送方可安全重试而不产生重复回复。
-- 历史行（V51 之前/未带 key）保持 NULL；Postgres 唯一索引允许多个 NULL。
ALTER TABLE site_feedback_reply ADD COLUMN client_key VARCHAR(64);

CREATE UNIQUE INDEX site_feedback_reply_idempotency_idx
    ON site_feedback_reply (feedback_id, author_role, author_keycloak_user_id, client_key);