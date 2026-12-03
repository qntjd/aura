package com.aura.server.config;

import org.springframework.boot.context.properties.ConfigurationProperties;

import java.util.List;


@ConfigurationProperties(prefix = "aura")
public record AuraProperties(Anthropic anthropic, Agent agent, Cors cors) {

    public record Anthropic(String apiKey, String baseUrl, String version, String model, int maxTokens) {
        public boolean configured() {
            return apiKey != null && !apiKey.isBlank();
        }
    }

    public record Agent(int historyLimit, int maxToolRounds, int maxMemoriesInPrompt) {}

    public record Cors(List<String> allowedOrigins) {}
}
