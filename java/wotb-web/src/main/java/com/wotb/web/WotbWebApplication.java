package com.wotb.web;

import com.wotb.core.observability.DeploymentFactMetrics;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.context.annotation.Bean;
import org.springframework.scheduling.annotation.EnableScheduling;

@SpringBootApplication
@EnableScheduling
public class WotbWebApplication {
    @Bean
    DeploymentFactMetrics deploymentFactMetrics() {
        return new DeploymentFactMetrics("business-api");
    }

    public static void main(final String[] args) {
        SpringApplication.run(WotbWebApplication.class, args);
    }
}
