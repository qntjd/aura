package com.aura.server.agent;

import com.aura.server.agent.AgentDtos.AgentReply;
import com.aura.server.agent.AgentDtos.AgentStep;
import com.aura.server.config.AuraProperties;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.springframework.data.domain.PageRequest;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * 에이전트 루프
 *  1) 시스템 프롬프트(성격 + 현재 시각 + 기억) + 최근 대화 + 새 메시지를 Claude에 보낸다
 *  2) stop_reason 이 tool_use 면 도구를 실행하고 tool_result 를 붙여 다시 보낸다 → 반복
 *  3) 최종 텍스트를 답변으로, 실행한 도구를 steps 로 돌려준다
 */
@Service
public class AgentService {

    private final ClaudeClient claude;
    private final AgentTools tools;
    private final SystemPromptBuilder prompts;
    private final ChatMessageRepository history;
    private final ObjectMapper om;
    private final AuraProperties props;

    public AgentService(ClaudeClient claude, AgentTools tools, SystemPromptBuilder prompts,
                        ChatMessageRepository history, ObjectMapper om, AuraProperties props) {
        this.claude = claude;
        this.tools = tools;
        this.prompts = prompts;
        this.history = history;
        this.om = om;
        this.props = props;
    }

    public boolean configured() {
        return claude.configured();
    }

    public AgentReply run(String sessionId, String message) {
        ArrayNode messages = om.createArrayNode();
        for (ChatMessage h : recentHistory(sessionId)) {
            messages.addObject().put("role", h.getRole()).put("content", h.getText());
        }
        // API 규칙: 첫 메시지는 user (기록이 잘려 assistant로 시작하면 제거)
        while (!messages.isEmpty() && !"user".equals(messages.get(0).path("role").asText())) messages.remove(0);
        messages.addObject().put("role", "user").put("content", message);

        String system = prompts.build();
        List<AgentStep> steps = new ArrayList<>();
        String finalText = "";

        for (int round = 0; round < props.agent().maxToolRounds(); round++) {
            ObjectNode body = om.createObjectNode()
                    .put("model", props.anthropic().model())
                    .put("max_tokens", props.anthropic().maxTokens())
                    .put("system", system);
            body.set("tools", tools.definitions());
            body.set("messages", messages);

            JsonNode res = claude.createMessage(body);
            JsonNode content = res.path("content");
            String text = joinText(content);
            List<JsonNode> toolUses = new ArrayList<>();
            content.forEach(b -> { if ("tool_use".equals(b.path("type").asText())) toolUses.add(b); });

            if (!"tool_use".equals(res.path("stop_reason").asText()) || toolUses.isEmpty()) {
                finalText = text;
                break;
            }

            messages.addObject().put("role", "assistant").set("content", content);
            ArrayNode results = om.createArrayNode();
            for (JsonNode tu : toolUses) {
                AgentTools.Outcome out = tools.execute(tu.path("name").asText(), tu.path("input"));
                steps.add(out.step());
                results.addObject()
                        .put("type", "tool_result")
                        .put("tool_use_id", tu.path("id").asText())
                        .put("content", out.result());
            }
            messages.addObject().put("role", "user").set("content", results);
            finalText = text; // 라운드 한도에 걸리면 마지막 텍스트라도 돌려준다
        }

        if (finalText.isBlank()) finalText = steps.isEmpty() ? "죄송해요, 답을 만들지 못했어요." : "처리했어요.";
        history.save(new ChatMessage(sessionId, "user", message));
        history.save(new ChatMessage(sessionId, "assistant", finalText));
        return new AgentReply(finalText, steps, null);
    }

    private List<ChatMessage> recentHistory(String sessionId) {
        List<ChatMessage> recent = new ArrayList<>(history.findBySessionIdOrderByIdDesc(
                sessionId, PageRequest.of(0, props.agent().historyLimit())));
        Collections.reverse(recent);
        return recent;
    }

    private static String joinText(JsonNode content) {
        List<String> parts = new ArrayList<>();
        content.forEach(b -> { if ("text".equals(b.path("type").asText())) parts.add(b.path("text").asText()); });
        return String.join("\n", parts).trim();
    }
}
