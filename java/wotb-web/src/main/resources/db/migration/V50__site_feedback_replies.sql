ALTER TABLE site_feedback
    ADD COLUMN author_keycloak_user_id VARCHAR(64),
    ADD COLUMN author_username VARCHAR(128),
    ADD COLUMN author_display_name VARCHAR(64),
    ADD COLUMN author_last_read_at TIMESTAMPTZ,
    ADD COLUMN admin_last_read_at TIMESTAMPTZ;

CREATE INDEX site_feedback_author_idx ON site_feedback (author_keycloak_user_id, created_at DESC);

CREATE TABLE site_feedback_reply (
    id BIGSERIAL PRIMARY KEY,
    feedback_id BIGINT NOT NULL REFERENCES site_feedback(id) ON DELETE CASCADE,
    author_role VARCHAR(8) NOT NULL
        CONSTRAINT site_feedback_reply_role_check CHECK (author_role IN ('AUTHOR', 'ADMIN')),
    author_keycloak_user_id VARCHAR(64) NOT NULL,
    author_display VARCHAR(128),
    body TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX site_feedback_reply_feedback_idx ON site_feedback_reply (feedback_id, id);

ALTER TABLE site_feedback DROP CONSTRAINT site_feedback_status_check;
ALTER TABLE site_feedback
    ADD CONSTRAINT site_feedback_status_check CHECK (status IN ('PENDING', 'REPLIED', 'FIXED', 'CLOSED'));
