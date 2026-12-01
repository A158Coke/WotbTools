package com.wotb.web.sitefeedback;

import com.wotb.web.config.ApiErrorTestConfig;
import com.wotb.web.config.SecurityConfig;
import com.wotb.web.exceptionhandler.GlobalExceptionHandler;
import com.wotb.web.sitefeedback.controller.SiteFeedbackController;
import com.wotb.web.sitefeedback.dto.MySiteFeedbackPage;
import com.wotb.web.sitefeedback.dto.MySiteFeedbackThread;
import com.wotb.web.sitefeedback.dto.SiteFeedbackCreated;
import com.wotb.web.sitefeedback.dto.SiteFeedbackReply;
import com.wotb.web.sitefeedback.dto.SiteFeedbackStatus;
import com.wotb.web.sitefeedback.dto.SiteFeedbackReplyAuthorRole;
import com.wotb.web.sitefeedback.dto.SiteFeedbackUnreadCount;
import com.wotb.web.sitefeedback.dto.SiteFeedbackPage;
import com.wotb.web.sitefeedback.service.SiteFeedbackService;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Import;
import org.springframework.mock.web.MockServletContext;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.support.AnnotationConfigWebApplicationContext;
import org.springframework.web.servlet.config.annotation.EnableWebMvc;

import java.time.Instant;
import java.util.List;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.jwt;
import static org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers.springSecurity;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

class SiteFeedbackHttpTest {
    private AnnotationConfigWebApplicationContext context;
    private MockMvc mvc;

    @BeforeEach void setup() {
        context = new AnnotationConfigWebApplicationContext();
        context.setServletContext(new MockServletContext());
        context.register(TestConfig.class);
        context.refresh();
        mvc = MockMvcBuilders.webAppContextSetup(context).apply(springSecurity()).build();
    }

    @AfterEach void close() { context.close(); }

    @Test void authenticatedCreationAndAdminAuthorization() throws Exception {
        final var service = context.getBean(SiteFeedbackService.class);
        when(service.createFromStream(any(), any())).thenReturn(new SiteFeedbackCreated("1", Instant.parse("2026-01-01T00:00:00Z")));
        when(service.list(eq(0), eq(25), eq((String) null))).thenReturn(new SiteFeedbackPage(List.of(), 0, 25, 0, 0));
        final String body = "{\"reasonCodes\":[\"BUG\"]}";
        final var admin = new SimpleGrantedAuthority("ROLE_wotbtools-admin");
        mvc.perform(post("/api/site-feedback").contentType("application/json").content(body))
                .andExpect(status().isUnauthorized());
        mvc.perform(post("/api/site-feedback").contentType("application/json").content(body).with(jwt()))
                .andExpect(status().isCreated()).andExpect(jsonPath("$.id").value("1"))
                .andExpect(jsonPath("$.createdAt").value("2026-01-01T00:00:00Z"));
        mvc.perform(get("/api/admin/site-feedback")).andExpect(status().isUnauthorized());
        mvc.perform(get("/api/admin/site-feedback").with(jwt().authorities()))
                .andExpect(status().isForbidden());
        mvc.perform(get("/api/admin/site-feedback").with(jwt().authorities(new SimpleGrantedAuthority("ROLE_content-admin"))))
                .andExpect(status().isForbidden());
        mvc.perform(get("/api/admin/site-feedback/1").with(jwt().authorities()))
                .andExpect(status().isForbidden());
        mvc.perform(delete("/api/admin/site-feedback/1").with(jwt().authorities()))
                .andExpect(status().isForbidden());
        mvc.perform(patch("/api/admin/site-feedback/1/status").contentType("application/json")
                        .content("{\"status\":\"FIXED\"}"))
                .andExpect(status().isUnauthorized());
        mvc.perform(patch("/api/admin/site-feedback/1/status").with(jwt().authorities())
                        .contentType("application/json").content("{\"status\":\"FIXED\"}"))
                .andExpect(status().isForbidden());
        mvc.perform(patch("/api/admin/site-feedback/1/status")
                        .with(jwt().authorities(new SimpleGrantedAuthority("ROLE_content-admin")))
                        .contentType("application/json").content("{\"status\":\"FIXED\"}"))
                .andExpect(status().isForbidden());
        mvc.perform(patch("/api/admin/site-feedback/1/status").with(jwt().authorities(admin))
                        .contentType("application/json").content("{\"status\":\"FIXED\"}"))
                .andExpect(status().isNoContent());
        mvc.perform(delete("/api/admin/site-feedback/1").with(jwt().authorities(admin)))
                .andExpect(status().isNoContent());
        mvc.perform(get("/api/admin/site-feedback").with(jwt().authorities(admin)))
                .andExpect(status().isOk()).andExpect(jsonPath("$.items").isArray());
    }

    @Test void authorThreadEndpointsAuthorizeByAuthenticationAndAdminByRole() throws Exception {
        final var service = context.getBean(SiteFeedbackService.class);
        final var reply = new SiteFeedbackReply("7", SiteFeedbackReplyAuthorRole.ADMIN, null, "received",
                Instant.parse("2026-01-02T00:00:00Z"));
        when(service.listMine(any(), eq(0), eq(25), any())).thenReturn(new MySiteFeedbackPage(List.of(), 0, 25, 0, 0, false));
        when(service.myUnreadCount(any())).thenReturn(new SiteFeedbackUnreadCount(2));
        when(service.myThread(any(), eq("5"))).thenReturn(new MySiteFeedbackThread("5", List.of(), "note", "hof",
                Instant.parse("2026-01-01T00:00:00Z"), SiteFeedbackStatus.REPLIED, List.of(reply), 2));
        when(service.replyAsAuthor(any(), any(), any(), eq("5"), any())).thenReturn(reply);
        when(service.replyAsAdmin(any(), eq("9"), any())).thenReturn(reply);

        // 作者侧：仅要求登录，不要求角色
        mvc.perform(get("/api/users/site-feedback")).andExpect(status().isUnauthorized());
        mvc.perform(get("/api/users/site-feedback").with(jwt()))
                .andExpect(status().isOk()).andExpect(jsonPath("$.items").isArray());
        // beforeId 游标参数被控制器接受并转交 service
        mvc.perform(get("/api/users/site-feedback").param("beforeId", "42").with(jwt()))
                .andExpect(status().isOk()).andExpect(jsonPath("$.items").isArray());
        mvc.perform(get("/api/users/site-feedback/unread-count")).andExpect(status().isUnauthorized());
        mvc.perform(get("/api/users/site-feedback/unread-count").with(jwt()))
                .andExpect(status().isOk()).andExpect(jsonPath("$.count").value(2));
        mvc.perform(get("/api/users/site-feedback/5").with(jwt()))
                .andExpect(status().isOk()).andExpect(jsonPath("$.status").value("REPLIED"))
                .andExpect(jsonPath("$.replies[0].authorRole").value("ADMIN"));
        mvc.perform(post("/api/users/site-feedback/5/replies").with(jwt()).contentType("application/json")
                        .content("{\"body\":\"补充说明\"}"))
                .andExpect(status().isCreated()).andExpect(jsonPath("$.authorRole").value("ADMIN"));
        mvc.perform(post("/api/users/site-feedback/5/read").with(jwt()).contentType("application/json").content("{\"lastReplyId\":\"3\"}"))
                .andExpect(status().isNoContent());

        // 管理员回复/已读：ADMIN_PATTERN 下要求 wotbtools-admin
        final var admin = new SimpleGrantedAuthority("ROLE_wotbtools-admin");
        mvc.perform(post("/api/admin/site-feedback/9/replies").with(jwt()).contentType("application/json")
                        .content("{\"body\":\"received\"}"))
                .andExpect(status().isForbidden());
        mvc.perform(post("/api/admin/site-feedback/9/replies")
                        .with(jwt().authorities(new SimpleGrantedAuthority("ROLE_content-admin")))
                        .contentType("application/json").content("{\"body\":\"received\"}"))
                .andExpect(status().isForbidden());
        mvc.perform(post("/api/admin/site-feedback/9/replies").with(jwt().authorities(admin))
                        .contentType("application/json").content("{\"body\":\"received\"}"))
                .andExpect(status().isCreated()).andExpect(jsonPath("$.id").value("7"));
        mvc.perform(post("/api/admin/site-feedback/9/read").with(jwt().authorities(admin)).contentType("application/json").content("{\"lastReplyId\":\"4\"}"))
                .andExpect(status().isNoContent());
        mvc.perform(post("/api/admin/site-feedback/9/read").with(jwt()).contentType("application/json").content("{\"lastReplyId\":\"4\"}"))
                .andExpect(status().isForbidden());
    }

    @Configuration
    @EnableWebMvc
    @Import({SecurityConfig.class, ApiErrorTestConfig.class, GlobalExceptionHandler.class})
    static class TestConfig {
        @Bean JwtDecoder jwtDecoder() { return mock(JwtDecoder.class); }
        @Bean SiteFeedbackService service() { return mock(SiteFeedbackService.class); }
        @Bean SiteFeedbackController controller(final SiteFeedbackService service) {
            return new SiteFeedbackController(service);
        }
    }
}
