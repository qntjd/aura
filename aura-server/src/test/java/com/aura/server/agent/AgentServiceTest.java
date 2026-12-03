package com.aura.server.agent;

import com.aura.server.config.AuraProperties;
import com.aura.server.memory.MemoryRepository;
import com.aura.server.memory.MemoryService;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.orm.jpa.DataJpaTest;
import org.springframework.http.MediaType;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.web.client.RestClient;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.*;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess;

/**
 * 가짜 Claude 응답으로 에이전트 루프를 검증한다 (실제 API 호출 없음).
 *  - tool_use(save_memory) → 기억 저장 → tool_result 전달 → 최종 답변
 *  - 다음 대화의 시스템 프롬프트에 저장된 기억이 들어가는지
 */
@DataJpaTest
class AgentServiceTest {

    @Autowired MemoryRepository memoryRepo;
    @Autowired ChatMessageRepository chatRepo;

    MockRestServiceServer server;
    AgentService agent;
    MemoryService memories;

    @BeforeEach
    void setUp() {
        AuraProperties props = new AuraProperties(
                new AuraProperties.Anthropic("sk-test", "http://claude.test", "2023-06-01", "claude-haiku-5-5", 1024),
                new AuraProperties.Agent(20, 6, 120),
                new AuraProperties.Cors(List.of("http://localhost:3000")));
        ObjectMapper om = new ObjectMapper();
        RestClient.Builder builder = RestClient.builder();
        server = MockRestServiceServer.bindTo(builder).build();

        memories = new MemoryService(memoryRepo);
        agent = new AgentService(new ClaudeClient(builder, props), new AgentTools(memories, om),
                new SystemPromptBuilder(memories, props), chatRepo, om, props);
    }

    @Test
    void 도구로_기억을_저장하고_다음_대화에_반영한다() {
        // 1라운드: Claude가 save_memory 호출
        server.expect(requestTo("http://claude.test/v1/messages"))
                .andExpect(header("x-api-key", "sk-test"))
                .andExpect(header("anthropic-version", "2023-06-01"))
                .andExpect(jsonPath("$.tools[0].name").value("save_memory"))
                .andRespond(withSuccess("""
                        {"content":[{"type":"text","text":"반가워요."},
                                    {"type":"tool_use","id":"tu_1","name":"save_memory",
                                     "input":{"content":"이름은 K","category":"profile"}}],
                         "stop_reason":"tool_use"}""", MediaType.APPLICATION_JSON));
        // 2라운드: tool_result를 받고 최종 답변
        server.expect(requestTo("http://claude.test/v1/messages"))
                .andExpect(jsonPath("$.messages[2].content[0].type").value("tool_result"))
                .andExpect(jsonPath("$.messages[2].content[0].tool_use_id").value("tu_1"))
                .andRespond(withSuccess("""
                        {"content":[{"type":"text","text":"기억해 둘게요."}],"stop_reason":"end_turn"}""",
                        MediaType.APPLICATION_JSON));
        // 새 세션: 시스템 프롬프트에 기억이 들어가야 한다
        server.expect(requestTo("http://claude.test/v1/messages"))
                .andExpect(jsonPath("$.system").value(org.hamcrest.Matchers.containsString("(profile) 이름은 K")))
                .andExpect(jsonPath("$.messages.length()").value(1))
                .andRespond(withSuccess("""
                        {"content":[{"type":"text","text":"K님이시죠."}],"stop_reason":"end_turn"}""",
                        MediaType.APPLICATION_JSON));

        var first = agent.run("s1", "내 이름은 K야, 기억해 줘");
        assertThat(first.reply()).isEqualTo("기억해 둘게요.");
        assertThat(first.steps()).extracting(AgentDtos.AgentStep::tool).containsExactly("save_memory");
        assertThat(memories.list()).extracting(m -> m.getContent()).containsExactly("이름은 K");
        assertThat(chatRepo.count()).isEqualTo(2);

        var second = agent.run("s2", "내 이름이 뭐야?");
        assertThat(second.reply()).isEqualTo("K님이시죠.");
        server.verify();
    }
}
