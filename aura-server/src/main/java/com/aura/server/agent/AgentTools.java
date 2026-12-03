package com.aura.server.agent;

import com.aura.server.agent.AgentDtos.AgentStep;
import com.aura.server.memory.Memory;
import com.aura.server.memory.MemoryService;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;

/**
 * Claude가 호출할 수 있는 도구 목록과 실행기.
 * 새 기능(마감 관리, 웹 검색 등)은 여기에 도구를 추가하는 식으로 늘려 간다.
 */
@Component
public class AgentTools {

    public record Outcome(String result, AgentStep step) {}

    private final MemoryService memories;
    private final ArrayNode definitions;

    public AgentTools(MemoryService memories, ObjectMapper om) {
        this.memories = memories;
        this.definitions = om.valueToTree(List.of(
                tool("save_memory",
                        "사용자에 대해 앞으로도 계속 유효한 정보를 장기 기억에 저장한다. 예: 이름·직업, 선호(말투·형식), 진행 중인 프로젝트, 마감일·일정, 자주 언급하는 사람. "
                                + "한 번만 쓰고 끝날 정보나 이미 기억에 있는 내용은 저장하지 않는다. 비밀번호·카드번호·주민번호 같은 민감 정보는 절대 저장하지 않는다. "
                                + "content는 '~함', '~임'처럼 짧은 한 문장으로.",
                        Map.of("content", Map.of("type", "string", "description", "저장할 사실 한 문장"),
                                "category", Map.of("type", "string", "enum", List.copyOf(MemoryService.CATEGORIES))),
                        List.of("content", "category")),
                tool("update_memory",
                        "기존 기억의 내용이 바뀌었을 때 고친다 (예: 마감일 변경, 프로젝트 상태 변경). id는 시스템 프롬프트의 기억 목록에 있다.",
                        Map.of("id", Map.of("type", "string"), "content", Map.of("type", "string")),
                        List.of("id", "content")),
                tool("delete_memory",
                        "사용자가 잊으라고 하거나 더 이상 사실이 아닌 기억을 지운다.",
                        Map.of("id", Map.of("type", "string")),
                        List.of("id")),
                tool("search_memory",
                        "기억 목록이 길어서 시스템 프롬프트에 다 안 보일 때, 키워드로 기억을 찾는다.",
                        Map.of("query", Map.of("type", "string")),
                        List.of("query"))
        ));
    }

    private static Map<String, Object> tool(String name, String description, Map<String, Object> props, List<String> required) {
        return Map.of(
                "name", name,
                "description", description,
                "input_schema", Map.of("type", "object", "properties", props, "required", required));
    }

    public ArrayNode definitions() {
        return definitions.deepCopy();
    }

    public Outcome execute(String name, JsonNode input) {
        String content = text(input, "content");
        String id = text(input, "id");
        return switch (name) {
            case "save_memory" -> {
                if (content.isBlank()) yield new Outcome("content가 비어 있음", new AgentStep(name, "실패: 내용 없음"));
                Memory m = memories.add(content, text(input, "category"));
                yield new Outcome("저장됨 (id=" + m.getId() + ")", new AgentStep(name, "기억함 · " + m.getContent()));
            }
            case "update_memory" -> memories.update(id, content)
                    .map(m -> new Outcome("수정됨 (id=" + m.getId() + ")", new AgentStep(name, "기억 수정 · " + m.getContent())))
                    .orElseGet(() -> new Outcome("해당 id의 기억이 없음", new AgentStep(name, "실패: 기억을 찾지 못함")));
            case "delete_memory" -> memories.delete(id)
                    .map(m -> new Outcome("삭제됨 (id=" + m.getId() + ")", new AgentStep(name, "잊음 · " + m.getContent())))
                    .orElseGet(() -> new Outcome("해당 id의 기억이 없음", new AgentStep(name, "실패: 기억을 찾지 못함")));
            case "search_memory" -> {
                String q = text(input, "query");
                List<Memory> found = memories.search(q);
                String result = found.isEmpty() ? "일치하는 기억 없음"
                        : found.stream().map(SystemPromptBuilder::format).collect(Collectors.joining("\n"));
                yield new Outcome(result, new AgentStep(name, "기억 검색 · \"" + q + "\" " + found.size() + "건"));
            }
            default -> new Outcome("알 수 없는 도구: " + name, new AgentStep(name, "알 수 없는 도구"));
        };
    }

    private static String text(JsonNode node, String field) {
        JsonNode v = node == null ? null : node.get(field);
        return v == null || v.isNull() ? "" : v.asText();
    }
}
