package com.aura.server.agent;

import jakarta.persistence.*;

import java.time.Instant;

/** 세션별 대화 기록 (사용자 말 / 아우라 답) */
@Entity
@Table(name = "chat_message", indexes = @Index(name = "idx_chat_session", columnList = "sessionId,id"))
public class ChatMessage {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(nullable = false, length = 64)
    private String sessionId;

    /** user | assistant */
    @Column(nullable = false, length = 10)
    private String role;

    @Lob
    @Column(nullable = false)
    private String text;

    @Column(nullable = false)
    private Instant createdAt;

    protected ChatMessage() {}

    public ChatMessage(String sessionId, String role, String text) {
        this.sessionId = sessionId;
        this.role = role;
        this.text = text;
        this.createdAt = Instant.now();
    }

    public Long getId() { return id; }
    public String getSessionId() { return sessionId; }
    public String getRole() { return role; }
    public String getText() { return text; }
    public Instant getCreatedAt() { return createdAt; }
}
