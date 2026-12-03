package com.aura.server;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.context.properties.ConfigurationPropertiesScan;

@SpringBootApplication
@ConfigurationPropertiesScan
public class AuraServerApplication {
    public static void main(String[] args) {
        SpringApplication.run(AuraServerApplication.class, args);
    }
}
