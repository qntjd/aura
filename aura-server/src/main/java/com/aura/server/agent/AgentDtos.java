package com.aura.server.agent;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

import java.util.List;

/** 화면(Next.js)과 주고받는 형식 — 프론트 lib/agent.ts 와 같은 계약 */
public final class AgentDtos {
    private AgentDtos() {}

    public record ChatRequest(
            @NotBlank @Size(max = 64) String sessionId,
            @NotBlank @Size(max = 4000) String message) {}

    public record AgentStep(String tool, String summary) {}

    public record AgentReply(String reply, List<AgentStep> steps, List<String> suggestions) {}
}
