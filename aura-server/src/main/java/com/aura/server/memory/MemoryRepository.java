package com.aura.server.memory;

import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;
import java.util.Optional;

public interface MemoryRepository extends JpaRepository<Memory, String> {

    List<Memory> findAllByOrderByUpdatedAtDesc();

    Optional<Memory> findFirstByContent(String content);

    List<Memory> findByContentContainingIgnoreCaseOrderByUpdatedAtDesc(String keyword);
}
