package com.wotb.web.sitefeedback;

import com.github.dockerjava.api.model.ExposedPort;
import com.github.dockerjava.api.model.PortBinding;
import com.github.dockerjava.api.model.Ports;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.postgresql.PostgreSQLContainer;
import tools.jackson.databind.json.JsonMapper;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.mock;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.jwt;
import static org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers.springSecurity;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@Testcontainers
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.MOCK)
@Import(SiteFeedbackIntegrationTest.TestJwt.class)
class SiteFeedbackIntegrationTest {
    @Container static final PostgreSQLContainer POSTGRES = new PostgreSQLContainer("postgres:18-alpine")
            .withDatabaseName("wotb").withUsername("wotb").withPassword("test-only")
            .withCreateContainerCmdModifier(command -> command.getHostConfig().withPortBindings(
                    new PortBinding(Ports.Binding.bindIp("127.0.0.1"), new ExposedPort(5432))));

    @DynamicPropertySource static void properties(final DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", POSTGRES::getPassword);
        registry.add("spring.security.oauth2.resourceserver.jwt.issuer-uri", () -> "http://test-issuer");
        registry.add("keycloak.admin.server-url", () -> "http://test-keycloak");
        registry.add("keycloak.admin.realm", () -> "test");
        registry.add("keycloak.admin.client-id", () -> "test");
        registry.add("keycloak.admin.client-secret", () -> "test");
        registry.add("wotb.broadcast.cos.bucket", () -> "");
        registry.add("wotb.tournament.recognition-signing-key", () -> "integration-only-32-byte-signing-secret");
    }

    @TestConfiguration static class TestJwt {
        @Bean JwtDecoder testJwtDecoder() { return mock(JwtDecoder.class); }
    }

    @Autowired WebApplicationContext context;
    @Autowired JdbcTemplate jdbc;
    private MockMvc mvc;

    @BeforeEach void setup() {
        jdbc.execute("TRUNCATE site_feedback_reply, site_feedback RESTART IDENTITY");
        mvc = MockMvcBuilders.webAppContextSetup(context).apply(springSecurity()).build();
    }

    @Test void authenticatedFeedbackRoundTripsThroughDatabaseAndAdminSecurity() throws Exception {
        final var admin = new SimpleGrantedAuthority("ROLE_wotbtools-admin");
        final String body = "{\"reasonCodes\":[\"BUG\"],\"feedbackText\":\"note\",\"pageView\":\"hof\"}";
        final String result = mvc.perform(post("/api/site-feedback").with(jwt()).contentType("application/json").content(body))
                .andExpect(status().isCreated()).andExpect(jsonPath("$.createdAt").isString())
                .andReturn().getResponse().getContentAsString();
        final String id = JsonMapper.builder().build().readTree(result).get("id").asString();
        mvc.perform(get("/api/admin/site-feedback").with(jwt().authorities()))
                .andExpect(status().isForbidden());
        mvc.perform(get("/api/admin/site-feedback?reason=BUG&size=1").with(jwt().authorities(admin)))
                .andExpect(status().isOk()).andExpect(jsonPath("$.totalItems").value(1))
                .andExpect(jsonPath("$.items[0].pageView").value("hof"))
                .andExpect(jsonPath("$.items[0].status").value("PENDING"));
        mvc.perform(get("/api/admin/site-feedback?reason=FACT_ERROR").with(jwt().authorities(admin)))
                .andExpect(status().isBadRequest());
        mvc.perform(get("/api/admin/site-feedback?size=101").with(jwt().authorities(admin)))
                .andExpect(status().isBadRequest());
        mvc.perform(get("/api/admin/site-feedback/" + id).with(jwt().authorities(admin)))
                .andExpect(status().isOk()).andExpect(jsonPath("$.feedbackText").value("note"))
                .andExpect(jsonPath("$.status").value("PENDING"));
        mvc.perform(delete("/api/admin/site-feedback/" + id).with(jwt().authorities(admin)))
                .andExpect(status().isNoContent());
        mvc.perform(get("/api/admin/site-feedback/" + id).with(jwt().authorities(admin)))
                .andExpect(status().isNotFound());
    }

    @Test void adminUpdatesStatusAndRejectsInvalidOrMissingRecords() throws Exception {
        final var admin = new SimpleGrantedAuthority("ROLE_wotbtools-admin");
        final String created = mvc.perform(post("/api/site-feedback").with(jwt()).contentType("application/json")
                        .content("{\"reasonCodes\":[\"BUG\"]}"))
                .andExpect(status().isCreated()).andReturn().getResponse().getContentAsString();
        final String id = JsonMapper.builder().build().readTree(created).get("id").asString();
        final String path = "/api/admin/site-feedback/" + id + "/status";

        mvc.perform(patch(path).contentType("application/json").content("{\"status\":\"FIXED\"}"))
                .andExpect(status().isUnauthorized());
        mvc.perform(patch(path).with(jwt().authorities()).contentType("application/json")
                        .content("{\"status\":\"FIXED\"}"))
                .andExpect(status().isForbidden());
        mvc.perform(patch(path).with(jwt().authorities(admin)).contentType("application/json")
                        .content("{\"status\":\"FIXED\"}"))
                .andExpect(status().isNoContent());
        mvc.perform(get("/api/admin/site-feedback/" + id).with(jwt().authorities(admin)))
                .andExpect(status().isOk()).andExpect(jsonPath("$.status").value("FIXED"));
        mvc.perform(get("/api/admin/site-feedback").with(jwt().authorities(admin)))
                .andExpect(status().isOk()).andExpect(jsonPath("$.items[0].status").value("FIXED"));
        mvc.perform(patch(path).with(jwt().authorities(admin)).contentType("application/json")
                        .content("{\"status\":\"PENDING\"}"))
                .andExpect(status().isNoContent());
        assertEquals("PENDING", jdbc.queryForObject(
                "SELECT status FROM site_feedback WHERE id = ?", String.class, Long.parseLong(id)));

        for (final String body : new String[]{"{\"status\":\"DONE\"}", "{\"status\":\"FIXED\",\"extra\":true}", "{}"}) {
            mvc.perform(patch(path).with(jwt().authorities(admin)).contentType("application/json").content(body))
                    .andExpect(status().isBadRequest());
        }
        mvc.perform(patch("/api/admin/site-feedback/999999999/status").with(jwt().authorities(admin))
                        .contentType("application/json").content("{\"status\":\"FIXED\"}"))
                .andExpect(status().isNotFound());
        mvc.perform(delete("/api/admin/site-feedback/" + id).with(jwt().authorities(admin)))
                .andExpect(status().isNoContent());
        mvc.perform(patch(path).with(jwt().authorities(admin)).contentType("application/json")
                        .content("{\"status\":\"FIXED\"}"))
                .andExpect(status().isNotFound());
    }

    @Test void replyRoundTripFlipsStatusAndUnreadStateForBothSides() throws Exception {
        final var adminRole = new SimpleGrantedAuthority("ROLE_wotbtools-admin");
        final var alice = jwt().jwt(token -> token.subject("kc-alice")
                .claim("preferred_username", "alice").claim("displayName", "Alice"));
        final var adminJwt = jwt().jwt(token -> token.subject("kc-admin")).authorities(adminRole);
        final String created = mvc.perform(post("/api/site-feedback").with(alice)
                        .contentType("application/json").content("{\"reasonCodes\":[\"BUG\"],\"feedbackText\":\"note\"}"))
                .andExpect(status().isCreated()).andReturn().getResponse().getContentAsString();
        final String id = JsonMapper.builder().build().readTree(created).get("id").asString();

        // 无角色的登录用户不能走管理员回复端点
        mvc.perform(post("/api/admin/site-feedback/" + id + "/replies").with(jwt()).contentType("application/json")
                        .content("{\"body\":\"received\"}"))
                .andExpect(status().isForbidden());
        mvc.perform(post("/api/admin/site-feedback/" + id + "/replies").with(adminJwt)
                        .contentType("application/json").content("{\"body\":\"received\",\"clientKey\":\"integration-admin-1\"}"))
                .andExpect(status().isCreated()).andExpect(jsonPath("$.authorRole").value("ADMIN"));
        mvc.perform(get("/api/admin/site-feedback/" + id).with(adminJwt))
                .andExpect(status().isOk()).andExpect(jsonPath("$.status").value("REPLIED"))
                .andExpect(jsonPath("$.hasAuthor").value(true))
                .andExpect(jsonPath("$.replies.length()").value(1));

        mvc.perform(get("/api/users/site-feedback").with(alice))
                .andExpect(status().isOk()).andExpect(jsonPath("$.items[0].status").value("REPLIED"))
                .andExpect(jsonPath("$.items[0].unreadCount").value(1));
        mvc.perform(get("/api/users/site-feedback/unread-count").with(alice))
                .andExpect(status().isOk()).andExpect(jsonPath("$.count").value(1));
        final String thread = mvc.perform(get("/api/users/site-feedback/" + id).with(alice))
                .andExpect(status().isOk()).andExpect(jsonPath("$.replies[0].body").value("received"))
                .andReturn().getResponse().getContentAsString();
        final String lastReplyId = JsonMapper.builder().build().readTree(thread).get("replies").get(0).get("id").asString();
        mvc.perform(post("/api/users/site-feedback/" + id + "/read").with(alice).contentType("application/json")
                        .content("{\"lastReplyId\":\"" + lastReplyId + "\"}"))
                .andExpect(status().isNoContent());
        mvc.perform(post("/api/users/site-feedback/" + id + "/read").with(alice).contentType("application/json")
                        .content("{}"))
                .andExpect(status().isBadRequest());
        mvc.perform(get("/api/users/site-feedback/unread-count").with(alice))
                .andExpect(status().isOk()).andExpect(jsonPath("$.count").value(0));

        // 作者回复：状态回到 PENDING，管理员侧出现未读
        mvc.perform(post("/api/users/site-feedback/" + id + "/replies").with(alice)
                        .contentType("application/json").content("{\"body\":\"thanks\",\"clientKey\":\"integration-author-1\"}"))
                .andExpect(status().isCreated()).andExpect(jsonPath("$.authorRole").value("AUTHOR"));
        mvc.perform(get("/api/admin/site-feedback/" + id).with(adminJwt))
                .andExpect(status().isOk()).andExpect(jsonPath("$.status").value("PENDING"))
                .andExpect(jsonPath("$.unreadAuthorReplies").value(1))
                .andExpect(jsonPath("$.replies.length()").value(2));
        // 其他用户读不到这条线程
        mvc.perform(get("/api/users/site-feedback/" + id)
                        .with(jwt().jwt(jwt -> jwt.subject("kc-bob"))))
                .andExpect(status().isNotFound());
    }

    @Test void malformedFeedbackDoesNotLeakBodyIntoLogs() throws Exception {
        final var logger = (ch.qos.logback.classic.Logger) org.slf4j.LoggerFactory.getLogger(org.slf4j.Logger.ROOT_LOGGER_NAME);
        final var capture = new ch.qos.logback.core.read.ListAppender<ch.qos.logback.classic.spi.ILoggingEvent>();
        capture.start(); logger.addAppender(capture);
        try {
            final String secret = "private-feedback-unique-marker";
            mvc.perform(post("/api/site-feedback").with(jwt()).contentType("application/json")
                    .content("{\"feedbackText\":\"" + secret + "\",\"reasonCodes\":[],\"pageView\":\"Bad View\"}"))
                    .andExpect(status().isBadRequest());
            assertTrue(capture.list.stream().noneMatch(event -> event.getFormattedMessage().contains(secret)));
            assertEquals(0, jdbc.queryForObject("SELECT count(*) FROM site_feedback", Integer.class));
        } finally {
            logger.detachAppender(capture); capture.stop();
        }
    }
}
