package com.wotb.core.observability;

import io.micrometer.prometheusmetrics.PrometheusConfig;
import io.micrometer.prometheusmetrics.PrometheusMeterRegistry;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class DeploymentFactMetricsTest {
    private static final String INSTANCE = "b".repeat(12);
    private static final String REVISION = "a".repeat(40);
    private static final String DIGEST = "sha256:" + "c".repeat(64);

    @Test
    void projectsOnlyTheCurrentValidatedGenerationAtScrapeTime(@TempDir final Path directory) throws IOException {
        final var registry = new PrometheusMeterRegistry(PrometheusConfig.DEFAULT);
        new DeploymentFactMetrics("ai-service", INSTANCE, REVISION, directory).bindTo(registry);
        assertFalse(hasDeployment(registry));
        final Path record = directory.resolve(INSTANCE + ".properties");
        final String fact = "service=ai-service\ninstance=" + INSTANCE + "\nrevision=" + REVISION
                + "\ndigest=" + DIGEST + "\nsource=running_container\ndeployed_at=2025-01-01T00:00:00Z\n";
        Files.writeString(record, fact);
        assertTrue(registry.scrape().lines().anyMatch(line -> line.startsWith("wotb_deployment_timestamp_seconds{")
                && line.contains("digest=\"" + DIGEST + "\"") && line.contains("revision=\"" + REVISION + "\"")
                && line.contains("runtime_instance=\"" + INSTANCE + "\"")
                && Double.parseDouble(line.substring(line.lastIndexOf(' ') + 1)) == 1735689600.0));
        for (String mismatch : new String[] {fact.replace(REVISION, "d".repeat(40)),
                fact.replace(INSTANCE, "e".repeat(12)), fact.replace(DIGEST, "latest"),
                fact.replace("ai-service", "business-api"), fact.replace("2025-", "2225-")}) {
            Files.writeString(record, mismatch);
            assertFalse(hasDeployment(registry));
        }
        Files.delete(record);
        assertFalse(hasDeployment(registry));
    }

    private static boolean hasDeployment(final PrometheusMeterRegistry registry) {
        return registry.scrape().lines().anyMatch(line -> line.startsWith("wotb_deployment_timestamp_seconds{"));
    }
}
