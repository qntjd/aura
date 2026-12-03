package com.aura.server.memory;

import jakarta.persistence.*;

import java.time.Instant;
import java.util.UUID;


@Entity
@Table(name = "memory")
public class Memory {

    @Id
    @Column(length = 8)
    private String id;

    @Column(nullable = false, length = 500)
    private String content;

    @Column(nullable = false, length = 20)
    private String category;

    @Column(nullable = false)
    private Instant createdAt;

    @Column(nullable = false)
    private Instant updatedAt;

    protected Memory() {}

    public Memory(String content, String category) {
        this.id = UUID.randomUUID().toString().substring(0, 8);
        this.content = content;
        this.category = category;
        this.createdAt = Instant.now();
        this.updatedAt = this.createdAt;
    }

    public void changeContent(String content) {
        this.content = content;
        this.updatedAt = Instant.now();
    }

    public void touch() {
        this.updatedAt = Instant.now();
    }

    public String getId() { return id; }
    public String getContent() { return content; }
    public String getCategory() { return category; }
    public Instant getCreatedAt() { return createdAt; }
    public Instant getUpdatedAt() { return updatedAt; }
}
