package com.aura.server.memory;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;

@Service
@Transactional(readOnly = true)
public class MemoryService {

    public static final Set<String> CATEGORIES = Set.of("profile", "preference", "project", "schedule", "person", "etc");
    private static final int MAX_LEN = 500;

    private final MemoryRepository repo;

    public MemoryService(MemoryRepository repo) {
        this.repo = repo;
    }

    public List<Memory> list() {
        return repo.findAllByOrderByUpdatedAtDesc();
    }

    //중복시 갱신시각 수정
    @Transactional
    public Memory add(String content, String category) {
        String clean = trim(content);
        String cat = CATEGORIES.contains(category) ? category : "etc";
        return repo.findFirstByContent(clean)
                .map(m -> { m.touch(); return m; })
                .orElseGet(() -> repo.save(new Memory(clean, cat)));
    }

    @Transactional
    public Optional<Memory> update(String id, String content) {
        return repo.findById(id).map(m -> { m.changeContent(trim(content)); return m; });
    }

    @Transactional
    public Optional<Memory> delete(String id) {
        Optional<Memory> found = repo.findById(id);
        found.ifPresent(repo::delete);
        return found;
    }

    
    public List<Memory> search(String query) {
        Map<String, Memory> out = new LinkedHashMap<>();
        Arrays.stream(query.trim().split("\\s+"))
                .filter(w -> !w.isBlank())
                .forEach(w -> repo.findByContentContainingIgnoreCaseOrderByUpdatedAtDesc(w)
                        .forEach(m -> out.putIfAbsent(m.getId(), m)));
        return List.copyOf(out.values());
    }

    private static String trim(String s) {
        String t = s == null ? "" : s.trim();
        return t.length() > MAX_LEN ? t.substring(0, MAX_LEN) : t;
    }
}
