package com.aura.server.agent;

import com.aura.server.agent.AgentDtos.ChatRequest;
import jakarta.validation.Valid;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.util.Map;

/**
 *   GET  /api/agent/chat  → { configured }        화면이 LIVE/DEMO 배지를 정한다
 *   POST /api/agent/chat  { sessionId, message } → { reply, steps, suggestions }
 *                         501 = API 키 없음, 502 = Claude API 오류
 */
@RestController
@RequestMapping("/api/agent/chat")
public class AgentController {

    private static final Logger log = LoggerFactory.getLogger(AgentController.class);
    private final AgentService agent;

    public AgentController(AgentService agent) {
        this.agent = agent;
    }

    @GetMapping
    public Map<String, Boolean> status() {
        return Map.of("configured", agent.configured());
    }

    @PostMapping
    public ResponseEntity<?> chat(@Valid @RequestBody ChatRequest req) {
        if (!agent.configured()) {
            return ResponseEntity.status(501).body(Map.of("error", "not_configured"));
        }
        return ResponseEntity.ok(agent.run(req.sessionId(), req.message().trim()));
    }

    @ExceptionHandler(ClaudeClient.ClaudeApiException.class)
    public ResponseEntity<Map<String, String>> onClaudeError(ClaudeClient.ClaudeApiException e) {
        log.error("[agent] {}", e.getMessage());
        String msg = switch (e.status()) {
            case 401 -> "API 키가 올바르지 않아요.";
            case 429 -> "요청이 너무 많거나 크레딧이 부족해요. Console에서 확인해 주세요.";
            case 503, 529 -> "Claude 서버가 혼잡해요. 잠시 후 다시 시도해 주세요.";
            default -> "Claude API 오류(" + e.status() + ")가 났어요.";
        };
        return ResponseEntity.status(502).body(Map.of("error", "agent_error", "message", msg));
    }
}
