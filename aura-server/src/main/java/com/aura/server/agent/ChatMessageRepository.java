package com.aura.server.agent;

import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;

public interface ChatMessageRepository extends JpaRepository<ChatMessage, Long> {

    /** 최근 것부터 n개 (호출하는 쪽에서 시간순으로 뒤집는다) */
    List<ChatMessage> findBySessionIdOrderByIdDesc(String sessionId, Pageable page);
}
