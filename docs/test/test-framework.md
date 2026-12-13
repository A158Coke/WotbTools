# WotBTools 后端测试框架与规范

> 适用范围：`java/wotb-web`（以及共享域 `wotb-core`、`wotb-ai` 的通用 Java 测试约束）。前端 Vitest 与浏览器门禁见 [`docs/DEVELOPER_GUIDE.md`](../DEVELOPER_GUIDE.md) 与 [`docs/frontend/local-testing.md`](../frontend/local-testing.md)。

## 技术栈

后端运行在 **Java 25 + Spring Boot 4**（`java/pom.xml` 中 `springboot.version` 为 `4.1.1`），主测试技术栈为纯 Java 生态（不引入 Spock / Groovy，也不引入 Lombok）：

```text
JUnit 5
Mockito
AssertJ（及 JUnit 5 Assertions）
Spring Boot Test（@SpringBootTest / @MockitoBean / @MockitoSpyBean）
MockMvc + Spring Security Test
Testcontainers 2.x（postgres:18-alpine）
ArchUnit + Spring Modulith Test
```

## Maven 测试依赖

`java/wotb-web/pom.xml` 通过 `spring-boot-dependencies` BOM 管理测试依赖版本，核心测试依赖坐标如下（不手动覆写受 BOM 管理的版本号）：

```xml
<dependency>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-starter-test</artifactId>
    <scope>test</scope>
</dependency>

<dependency>
    <groupId>org.springframework.security</groupId>
    <artifactId>spring-security-test</artifactId>
    <scope>test</scope>
</dependency>

<dependency>
    <groupId>org.testcontainers</groupId>
    <artifactId>testcontainers</artifactId>
    <scope>test</scope>
</dependency>

<dependency>
    <groupId>org.testcontainers</groupId>
    <artifactId>testcontainers-postgresql</artifactId>
    <scope>test</scope>
</dependency>

<dependency>
    <groupId>org.testcontainers</groupId>
    <artifactId>testcontainers-junit-jupiter</artifactId>
    <scope>test</scope>
</dependency>

<dependency>
    <groupId>com.tngtech.archunit</groupId>
    <artifactId>archunit-junit5</artifactId>
    <version>${archunit.version}</version>
    <scope>test</scope>
</dependency>

<dependency>
    <groupId>org.springframework.modulith</groupId>
    <artifactId>spring-modulith-starter-test</artifactId>
    <version>${spring-modulith.version}</version>
    <scope>test</scope>
</dependency>
```

> **版本边界**：Spring Boot 4 配套 Testcontainers 2.x，artifactId 为 `testcontainers-postgresql` 与 `testcontainers-junit-jupiter`（不再使用 Testcontainers 1.x 的 `postgresql` / `junit-jupiter` 坐标）；同时 Spring Boot 4 已移除旧版 `@MockBean` / `@SpyBean`，统一使用 `org.springframework.test.context.bean.override.mockito.MockitoBean` / `MockitoSpyBean`。

## 测试目录结构

`wotb-web` 测试代码按与生产源码对齐的业务域与支撑包组织：

```text
java/wotb-web/src/test/java/com/wotb/web/
├── WebApiIntegrationTestSupport.java   # HoF / 公开检索等集成测试共享基类
├── admin/                              # AdminUserDeleteTest、AdminUserPaginationTest、KeycloakAdminUserServiceTest 等
├── aireviewfeedback/                   # AI 复盘反馈 HTTP / 持久化 / 集成测试
├── architecture/                       # CoreArchitectureTest、WebArchitectureTest、WebModuleArchitectureTest 等
├── archfixture/                        # 架构规则正反向夹具
├── battledata/                         # 匿名 Battle Data Collector 契约与持久化测试
├── config/                             # SecurityConfigTest、ApiErrorTestConfig、观测/日志契约测试
├── creator/                            # bilibili 推荐目录与头像上传测试
├── exceptionhandler/                   # GlobalExceptionHandler 与 canonical error envelope 测试
├── hof/                                # 单场名人堂策略、服务、控制器、迁移与 NoCascadeGuardTest
├── hundred/                            # 百场排行榜生命周期、证据与审核测试
├── mark3/                              # 三环排行榜提交、证据与审核测试
├── observability/                      # 健康检查与事件遥测测试
├── replay/                             # ReplayCapacityLimiter 与 ReplayModuleIntegrationTest
├── replayfile/                         # 回放哈希锁与物理存储测试
├── sitefeedback/                       # 站点反馈 HTTP / 持久化 / 回复线程集成测试
├── testsupport/                        # 跨测试复用的纯构造工具（如 ReplayFactsJson）
├── tournament/                         # 积分赛榜单、CSV 导入、联赛直播与封面集成测试
├── user/                               # Profile、绑定验证、新手引导、UserModuleIntegrationTest 等
└── util/                               # ApiException、UserText 等通用工具测试
```

## 测试分层策略

### 1. Service 与领域策略单元测试

使用 JUnit 5 + Mockito + AssertJ（或 JUnit Assertions），**不启动 Spring 上下文**。适合快速验证业务规则、状态机、错误码、外部依赖失败回滚意图与事务边界调用。

可采用显式 `mock(...)` + 构造器注入（推荐，与生产代码的显式构造器注入一致），或使用 `@ExtendWith(MockitoExtension.class)`。典型示例参考 `AdminUserDeleteTest`、`HallOfFameAdminServiceTest` 与 `HundredSubmissionLifecycleTest`：

```java
class AdminUserDeleteTest {

    private final UserProfiles userProfileService = mock(UserProfiles.class);
    private final AdminUserMapper mapper = mock(AdminUserMapper.class);
    private final AdminUserLogPersister logPersister = mock(AdminUserLogPersister.class);
    private final KeycloakAdminUserService keycloakAdminUserService = mock(KeycloakAdminUserService.class);
    private final PlatformTransactionManager txManager = mock(PlatformTransactionManager.class);

    private AdminUserService service() {
        return new AdminUserService(userProfileService, mapper, logPersister,
                keycloakAdminUserService, txManager);
    }

    @Test
    void rejectsSelfDeleteForThatEntryOnlyWithoutFailingTheRequest() {
        when(userProfileService.findSnapshotByKeycloakUserIdForUpdate("kc-a"))
                .thenReturn(Optional.empty());

        final DeleteUsersResponse response = service().deleteUsers(
                List.of("admin-sub", "kc-a"), true, adminJwt());

        assertThat(response.deleted()).isEqualTo(1);
        assertThat(response.failed()).isEqualTo(1);
        assertThat(response.results().getFirst().errorCode()).isEqualTo("CANNOT_DELETE_SELF");
        verify(keycloakAdminUserService, never()).deleteUser("admin-sub");
        verify(keycloakAdminUserService).deleteUser("kc-a");
    }
}
```

### 2. Controller / HTTP 与安全契约测试

使用 MockMvc 验证 HTTP method/path、参数绑定、JSON 序列化形状、状态码、canonical `ApiErrorResponse` 与角色权限（401 / 403），**不启动数据库**。仓库主要使用两种轻量形态：

- **独立 Controller 绑定测试**（无需安全链时）：`MockMvcBuilders.standaloneSetup(new HallOfFameAdminController(...)).build()`（参见 `HallOfFameAdminControllerTest`）。
- **带完整安全链与全局异常处理的轻量 Web 上下文**：通过 `AnnotationConfigWebApplicationContext` 导入 `SecurityConfig`、`ApiErrorTestConfig`、`GlobalExceptionHandler` 与目标 Controller，以 mock Bean 注入 `JwtDecoder` 和 Service，并用 `MockMvcBuilders.webAppContextSetup(context).apply(springSecurity()).build()` 构造 `MockMvc`（参见 `SiteFeedbackHttpTest`、`SecurityConfigTest`）：

```java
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
```

### 3. Persistence、Flyway 与 PostgreSQL 约束测试

凡涉及 Flyway 迁移、PostgreSQL 专有特性、partial unique index、CHECK 约束、外键 `RESTRICT` / `CASCADE`、行锁或事务语义，**必须使用真实 Testcontainers PostgreSQL（`postgres:18-alpine`）**，禁止使用 H2 替代。

可直接以 `DriverManagerDataSource` + `Flyway` / `ScriptUtils` + `JdbcTemplate` 验证持久化与迁移不变量，而不必启动完整 Spring Boot 应用：

- **Schema / 外键守卫**：如 `NoCascadeGuardTest` 执行完整 Flyway 迁移后查询 `information_schema`，断言没有任何 FK 指向 `user_profile`、HoF 主表无 FK、evidence 外键保持 `RESTRICT`，且全库 `ON DELETE CASCADE` 仅限经评审的域内父子表。
- **Repository / 迁移行为**：如 `SiteFeedbackPersistenceTest`、`HallOfFameMigrationTest`、`HofOwnershipMigrationTest`、`FeedbackStatusMigrationTest`。

### 4. Spring Boot 全链路集成测试与模块/架构测试

- **端到端集成测试**：针对关键跨层流程（Controller → Security → Service → Repository → PostgreSQL + Flyway），使用 `@Testcontainers` + `@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.MOCK)`，通过 `@DynamicPropertySource` 指向 `postgres:18-alpine` 容器，并用 `@MockitoBean` / `@MockitoSpyBean` 隔离外部对象存储或 Keycloak（参见 `SiteFeedbackIntegrationTest`、`BroadcastIntegrationTest`、`UserProfileEnsureIntegrationTest`；HoF API 集成测试复用 `WebApiIntegrationTestSupport`）。控制数量，不把所有单测都写成 `@SpringBootTest`。
- **Spring Modulith 模块测试**：使用 `@ApplicationModuleTest` 验证单个业务模块在其公开 API 边界内可独立启动（如 `UserModuleIntegrationTest` 中用 `@MockitoBean` 隔离 `UserProfileRepository`）。
- **ArchUnit & Spring Modulith 结构守卫**：`CoreArchitectureTest`、`WebArchitectureTest`、`WebModuleArchitectureTest` 随 `mvn test` 自动执行，守护包边界、依赖方向、禁字段注入与禁 Lombok（详见 [`docs/architecture/backend-modules.md`](../architecture/backend-modules.md)）。

## Keycloak 与 Spring Security 测试策略

普通单测与 Spring Boot 集成测试均不启动真实 Keycloak（真实 realm 与 OpenTofu 验收走独立的 `bash deploy/test-keycloak-tofu.sh`）：

1. **Keycloak Admin API**：全部经 `KeycloakAdminUserService` 封装，在业务测试中直接 mock。
2. **JWT 资源服务器与角色提取**：生产安全配置在 `SecurityConfig.jwtAuthenticationConverter()` 中解析 JWT 的 `realm_access.roles` 并转换为 `ROLE_<role>`（如 `ROLE_wotbtools-admin`、`ROLE_HoF-admin`、`ROLE_tournament-admin`、`ROLE_content-admin`）。
3. **MockMvc 身份模拟**：
   - 验证 Controller 鉴权规则时，使用 `SecurityMockMvcRequestPostProcessors.jwt()` 注入 `subject` / claims 与 `SimpleGrantedAuthority`：

```java
final var admin = new SimpleGrantedAuthority("ROLE_wotbtools-admin");
final var author = jwt().jwt(token -> token
        .subject("kc-alice")
        .claim("preferred_username", "alice")
        .claim("displayName", "Alice"));

mvc.perform(post("/api/site-feedback")
        .with(author)
        .contentType(MediaType.APPLICATION_JSON)
        .content("{\"reasonCodes\":[\"BUG\"]}"))
    .andExpect(status().isCreated());

mvc.perform(get("/api/admin/site-feedback")
        .with(jwt().authorities(admin)))
    .andExpect(status().isOk());
```

   - 验证 `SecurityConfig` 自身如何把 `realm_access.roles` 映射为 Spring role 时，mock `JwtDecoder.decode(...)` 返回包含 `realm_access` claim 的 `Jwt`，并发送 `Authorization: Bearer <token>` 请求头（参见 `SecurityConfigTest#realmAccessClaimShouldBecomeSpringRole`）。

## Testcontainers PostgreSQL 推荐配置

新建 PostgreSQL 集成测试优先使用 Testcontainers 2.x 的 `org.testcontainers.postgresql.PostgreSQLContainer` 与 `postgres:18-alpine`（与生产 Business PostgreSQL 镜像主版本一致），并在 `@DynamicPropertySource` 中显式配置数据源、`ddl-auto: validate`、`flyway.enabled: true` 及隔离外部依赖的测试占位配置：

```java
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.MOCK)
@Import(ExampleIntegrationTest.TestJwt.class)
class ExampleIntegrationTest {

    @Container
    static final PostgreSQLContainer POSTGRES = new PostgreSQLContainer("postgres:18-alpine")
            .withDatabaseName("wotb")
            .withUsername("wotb")
            .withPassword("test-only");

    @DynamicPropertySource
    static void properties(final DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", POSTGRES::getPassword);
        registry.add("spring.jpa.hibernate.ddl-auto", () -> "validate");
        registry.add("spring.flyway.enabled", () -> "true");
        registry.add("spring.security.oauth2.resourceserver.jwt.issuer-uri", () -> "http://test-issuer");
        registry.add("keycloak.admin.server-url", () -> "http://test-keycloak");
        registry.add("keycloak.admin.realm", () -> "test");
        registry.add("keycloak.admin.client-id", () -> "test");
        registry.add("keycloak.admin.client-secret", () -> "test");
    }

    @TestConfiguration
    static class TestJwt {
        @Bean JwtDecoder testJwtDecoder() {
            return mock(JwtDecoder.class);
        }
    }
}
```

## 命名、夹具与约束

- **类命名**：按职责命名，如 `*ServiceTest`、`*ControllerTest`、`*HttpTest`、`*PersistenceTest`、`*MigrationTest`、`*IntegrationTest`、`*ModuleIntegrationTest`。
- **方法命名**：使用清晰表达行为与不变量的驼峰自然语言（如 `rejectsSelfDeleteForThatEntryOnlyWithoutFailingTheRequest`、`authenticatedFeedbackRoundTripsThroughDatabaseAndAdminSecurity`），同一测试类保持一致风格。
- **测试数据构造**：优先在对应测试类或同包 `*TestSupport` / `testsupport` 放置静态工厂方法（如 `ReplayFactsJson`、`UserProfileServiceTestSupport`），避免在测试间共享可变全局状态。
- **每个测试独立清理数据**：`@BeforeEach` 清理涉及的表或重置 mock，不依赖测试方法执行顺序。

### 禁止事项

- 禁止引入 Spock / Groovy 或 Lombok。
- 禁止使用 H2 替代 PostgreSQL 验证迁移、约束、索引或锁行为。
- 禁止使用 Spring Boot 4 已移除的 `@MockBean` / `@SpyBean`（改用 `@MockitoBean` / `@MockitoSpyBean`）。
- 禁止在纯 Service 单元测试中启动完整 Spring 上下文，或无差别将所有测试写成 `@SpringBootTest`。
- 禁止 mock 被测对象本身或为覆盖率编写只验证无意义 getter/setter 的测试。
- 禁止在测试中依赖真实生产 Keycloak、真实生产数据库或外部对象存储。

## 常用命令

以下 Maven 命令均在 `java/` 目录下执行，并显式传入 `-s settings.xml`（`JAVA_HOME` 须指向 JDK 25）：

```bash
# 仅编译测试代码
cd java
mvn -s settings.xml -DskipTests -pl wotb-web -am test-compile

# 运行单个测试类（Targeted）
cd java
mvn -s settings.xml -pl wotb-web -Dtest=AdminUserDeleteTest test

# 运行单个测试方法
cd java
mvn -s settings.xml -pl wotb-web -Dtest=AdminUserDeleteTest#rejectsSelfDeleteForThatEntryOnlyWithoutFailingTheRequest test

# 运行单个集成测试类（需本机 Docker 可用）
cd java
mvn -s settings.xml -pl wotb-web -am -Dtest=SiteFeedbackIntegrationTest test

# 运行架构与 Spring Modulith 守卫测试
cd java
mvn -s settings.xml -pl wotb-web -am \
  "-Dtest=CoreArchitectureTest,WebArchitectureTest,WebArchitectureRuleMutationTest,WebModuleArchitectureTest,WebModuleArchitectureMutationTest" \
  -Dsurefire.failIfNoSpecifiedTests=false test

# 运行 wotb-web 模块测试（含依赖模块编译）
cd java
mvn -s settings.xml -pl wotb-web -am test

# 全量 verify（含 SpotBugs 检查，PR CI 与 Full-test 例外使用）
cd java
mvn -s settings.xml verify
```
