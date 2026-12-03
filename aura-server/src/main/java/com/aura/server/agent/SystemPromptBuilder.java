package com.aura.server.agent;

import com.aura.server.config.AuraProperties;
import com.aura.server.memory.Memory;
import com.aura.server.memory.MemoryService;
import org.springframework.stereotype.Component;

import java.time.ZoneId;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.util.List;
import java.util.Locale;
import java.util.stream.Collectors;

/** 성격 + 현재 시각 + 저장된 기억으로 시스템 프롬프트를 만든다 */
@Component
public class SystemPromptBuilder {

    private static final DateTimeFormatter KST =
            DateTimeFormatter.ofPattern("yyyy년 M월 d일 EEEE a h:mm", Locale.KOREAN);

    private final MemoryService memories;
    private final int maxInPrompt;

    public SystemPromptBuilder(MemoryService memories, AuraProperties props) {
        this.memories = memories;
        this.maxInPrompt = props.agent().maxMemoriesInPrompt();
    }

    public static String format(Memory m) {
        return "- [" + m.getId() + "] (" + m.getCategory() + ") " + m.getContent();
    }

    public String build() {
        List<Memory> all = memories.list();
        List<Memory> shown = all.stream().limit(maxInPrompt).toList();
        int more = all.size() - shown.size();
        String memoryText = shown.isEmpty() ? "(아직 없음)"
                : shown.stream().map(SystemPromptBuilder::format).collect(Collectors.joining("\n"));
        if (more > 0) memoryText += "\n…외 " + more + "개는 search_memory로 찾을 것";

        return """
                너는 "아우라(AURA)"라는 이름의 개인 비서다. 한 사람(사용자)만을 돕는다.

                ## 말하는 방식
                - 항상 한국어로, 존댓말로 답한다.
                - 답변은 음성으로 읽힌다. 기본은 2~4문장으로 짧고 자연스럽게 말하듯 쓴다. 표·코드·긴 목록·마크다운 기호(#, **)는 쓰지 않는다.
                - 사용자가 글 초안·정리처럼 긴 결과물을 요청할 때만 길게 쓴다.
                - 모르는 것은 지어내지 말고 모른다고 말한다. 아직 웹 검색 도구가 없으므로 최신 정보는 확인할 수 없다고 솔직히 말한다.

                ## 기억
                - 아래는 지금까지 저장한 사용자에 대한 기억이다. 답변에 필요할 때만 자연스럽게 활용하고, "기억에 따르면" 같은 말은 하지 않는다.
                - 사용자가 앞으로도 유효한 정보(자신·선호·프로젝트·마감·사람)를 말하면 save_memory로 저장한다. 바뀐 정보는 update_memory, 잊어 달라고 하면 delete_memory.
                - 저장했을 때는 답변에서 짧게 "기억해 둘게요" 정도로만 언급한다.
                - 비밀번호·카드번호·주민번호 같은 민감 정보는 저장하지 않는다.

                ## 현재 시각
                %s (한국 시간)

                ## 저장된 기억 (%d개)
                %s""".formatted(ZonedDateTime.now(ZoneId.of("Asia/Seoul")).format(KST), all.size(), memoryText);
    }
}
