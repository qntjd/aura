package com.aura.server.memory;

import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.Map;


@RestController
@RequestMapping("/api/memories")
public class MemoryController {

    private final MemoryService memories;

    public MemoryController(MemoryService memories) {
        this.memories = memories;
    }

    @GetMapping
    public Map<String, List<Memory>> list() {
        return Map.of("memories", memories.list());
    }

    @DeleteMapping("/{id}")
    public ResponseEntity<Map<String, Object>> delete(@PathVariable String id) {
        return memories.delete(id)
                .<ResponseEntity<Map<String, Object>>>map(m -> ResponseEntity.ok(Map.of("ok", true)))
                .orElseGet(() -> ResponseEntity.status(404).body(Map.of("error", "not_found")));
    }
}
