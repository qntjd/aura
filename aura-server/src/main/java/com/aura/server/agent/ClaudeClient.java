package com.aura.server.agent;

import com.aura.server.config.AuraProperties;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientResponseException;

/**
 * Claude Messages API 호출 (POST /v1/messages).
 * SDK 대신 RestClient 로 직접 호출해서 요청/응답 구조가 코드에 그대로 드러나게 했다.
 */
@Component
public class ClaudeClient {

    private final RestClient http;
    private final AuraProperties.Anthropic cfg;

    public ClaudeClient(RestClient.Builder builder, AuraProperties props) {
        this.cfg = props.anthropic();
        this.http = builder
                .baseUrl(cfg.baseUrl())
                .defaultHeader("x-api-key", cfg.apiKey() == null ? "" : cfg.apiKey())
                .defaultHeader("anthropic-version", cfg.version())
                .build();
    }

    public boolean configured() {
        return cfg.configured();
    }

    public JsonNode createMessage(ObjectNode body) {
        try {
            return http.post()
                    .uri("/v1/messages")
                    .contentType(MediaType.APPLICATION_JSON)
                    .body(body)
                    .retrieve()
                    .body(JsonNode.class);
        } catch (RestClientResponseException e) {
            throw new ClaudeApiException(e.getStatusCode().value(), e.getResponseBodyAsString());
        }
    }

    public static class ClaudeApiException extends RuntimeException {
        private final int status;

        public ClaudeApiException(int status, String body) {
            super("Claude API " + status + ": " + (body.length() > 300 ? body.substring(0, 300) : body));
            this.status = status;
        }

        public int status() { return status; }
    }
}
