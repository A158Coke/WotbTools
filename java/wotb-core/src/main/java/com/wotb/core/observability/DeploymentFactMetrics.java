package com.wotb.core.observability;

import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.binder.MeterBinder;
import io.micrometer.prometheusmetrics.PrometheusMeterRegistry;
import io.prometheus.metrics.core.metrics.GaugeWithCallback;

import java.io.IOException;
import java.io.Reader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.time.format.DateTimeParseException;
import java.util.Properties;
import java.util.regex.Pattern;

/** Exports the deployer's read-only record only from the process it identifies. */
public final class DeploymentFactMetrics implements MeterBinder {
    private static final Pattern INSTANCE = Pattern.compile("[a-f0-9]{12}");
    private static final Pattern REVISION = Pattern.compile("[a-f0-9]{40}");
    private static final Pattern DIGEST = Pattern.compile("sha256:[a-f0-9]{64}");

    private final String service;
    private final String instance;
    private final String revision;
    private final Path directory;

    public DeploymentFactMetrics(final String service) {
        this(service, System.getenv("HOSTNAME"), System.getenv("BUILD_COMMIT"), Path.of("/run/wotb/deployment-facts"));
    }

    DeploymentFactMetrics(final String service, final String instance, final String revision, final Path directory) {
        this.service = service;
        this.instance = instance;
        this.revision = revision;
        this.directory = directory;
    }

    @Override
    public void bindTo(final MeterRegistry registry) {
        if (!(registry instanceof PrometheusMeterRegistry prometheus)
                || instance == null || !INSTANCE.matcher(instance).matches()
                || revision == null || !REVISION.matcher(revision).matches()) {
            return;
        }
        GaugeWithCallback.builder()
                .name("wotb_deployment_timestamp_seconds")
                .help("UTC deployment time verified against this running container and image.")
                .labelNames("runtime_instance", "revision", "digest", "source")
                .callback(this::readCurrentRecord)
                .register(prometheus.getPrometheusRegistry());
    }

    private void readCurrentRecord(final GaugeWithCallback.Callback callback) {
        final Path file = directory.resolve(instance + ".properties");
        final Properties fact = new Properties();
        try (Reader reader = Files.newBufferedReader(file, StandardCharsets.US_ASCII)) {
            fact.load(reader);
            final String digest = fact.getProperty("digest", "");
            if (fact.size() != 6 || !service.equals(fact.getProperty("service"))
                    || !instance.equals(fact.getProperty("instance")) || !revision.equals(fact.getProperty("revision"))
                    || !DIGEST.matcher(digest).matches() || !"running_container".equals(fact.getProperty("source"))) {
                return;
            }
            final Instant deployed = Instant.parse(fact.getProperty("deployed_at", ""));
            if (deployed.isAfter(Instant.EPOCH) && !deployed.isAfter(Instant.now())) {
                callback.call(deployed.toEpochMilli() / 1000.0, instance, revision, digest, "running_container");
            }
        } catch (IOException | DateTimeParseException | IllegalArgumentException ignored) {
            // No validated fact yet (also the expected interval between readiness and publication).
        }
    }
}
