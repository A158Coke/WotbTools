# Bilibili UP 与优秀视频推荐

## 目录与访问权限

访客无需登录即可浏览。主导航在「更多」之前依次分组展示联赛积分榜、联赛直播回放与 Bilibili 推荐（`?view=recommendations`），桌面端与移动端共用同一导航源。公开入口采用单页结构：`?view=recommendations` 直接打开列表（优先展示 `UP`，无已发布 `UP` 时展示 `VIDEO`），两类均可见时显示「推荐 UP | 优秀视频」页签。切换页签写入 `?view=creators` 或 `?view=recommended-videos`（清除 `creatorCategory`，保留其他 query 与 hash）；既有 `creators` / `creatorCategory` 链接仍打开 UP 列表。不可用类型展示未发布提示与返回推荐入口的按钮。「更多」中不重复放公开入口。页签支持横向滚动，在触控设备（`pointer: coarse`）上保持 44px 触控热区，并自动滚动定位激活或键盘聚焦页签。

管理端为受 `content-admin` 保护的单一页面（`?view=creators-config`）。`recommendationType=UP|VIDEO` 选择共用的编辑表单与分类字典，默认 `UP`。`tournament-admin` 绝不隐含内容管理权限；全站角色 `wotbtools-admin` 同时具备两域权限，仅源于 Keycloak 的 composite realm role 继承。存在未保存表单项、字典输入或图片时，切换类型或离开页面须经确认；保存过程中阻止导航。Vue Router 拥有类型/分类历史；切换列表类型会清除先前分类，并保留无关 query 参数与 hash。

管理员维护两种推荐类型及其各自独立的分类字典；实力等级（level）仅限 `UP` 使用。目录不含收藏、投票池、公开投稿、激励进度、评分门槛或普通用户写入接口。记录与图片归属站点本身，与操作者账号解耦，不记录上传者主体，也不与账号删除/审计耦合。

## 卡片布局与分类筛选呈现

`UP` 与 `VIDEO` 卡片在同一网格行内对齐标题、简介/实力评估、分类与底部轨道；简介与全部分类完整展示，不做文字截断或额外展开按钮。底部将手动星级评分、外链按钮与独立管理员操作行分组排列，避免不同语言文案长度导致操作间距失衡。桌面端卡片评分居左、外链居右，长译文自动换行；平板与手机端保留堆叠评分与全宽外链。支持 CSS subgrid 的浏览器按子网格对齐轨道，其他浏览器保留 flex 布局并将底部锚定在卡片底边。

卡片在四季主题（`spring` / `summer` / `autumn` / `winter`）下使用同一结构，配语义 token 强调边、图标徽章、评分面及悬停/键盘聚焦抬升效果；动效时长遵循既有 reduced-motion token。`VIDEO` 标题旁保留固定高度的横向缩略图槽位：有效封面按完整比例居中容纳（不裁剪），无图或加载失败时在同一槽位展示占位图标；`UP` 标题旁保留等高圆形头像槽位，因此加载封面不会撑高相邻无图卡片或文字轨道。

URL 未携带分类参数时，目录默认展示全部推荐并折叠其余分类选项。独立的筛选按钮展开紧凑自动换行的分类按钮组；展开或收起不触发 API 请求，也不写入浏览历史。「全部分类」按钮始终清空筛选。选中分类处于折叠态时仍显示其名称；未知分类展示中性当前筛选标签。

带分类的深链以及浏览器的前进/后退进入分类时自动展开选项。数据刷新与 UI Profile 切换保留当前展开态。折叠后的选项移出键盘 Tab 顺序，收起时焦点返回切换按钮。空分类字典不显示筛选开关。

匿名访客与普通登录用户仅看到有已发布条目的类型与分类。仅 `VIDEO` 有数据时主入口与 `VIDEO` 视图仍正常开放；仅当两种类型均为空时才隐藏主入口。直接访问空类型深链展示未发布提示、重试按钮与返回入口操作。认证状态初始化完成后，若成功的公开刷新发现当前选中分类已消失，则将 URL 替换为该类型的「全部分类」（保留其余 query 与 hash）；认证未就绪期间保留管理员的空分类链接；读取失败不视为空目录。

已登录的 `content-admin` 保留所有技术支持的类型、管理入口以及完整类型字典（含空分类），可为各类型创建首条记录，且选中的空分类保持选中态。以上均为展示规则，不改变管理员写权限校验。

## 共享类型与视频字段

Flyway `V37` 在既有五张表上为推荐条目与分类扩展了不可变类型 `UP` / `VIDEO`（历史数据默认 `UP`，`VIDEO` 分类初始为空）。唯一约束更新为 `(type, bilibili_uid)`，附类型专属格式校验与带类型前缀的排序索引。物理列 `bilibili_uid` 与 `avatar_id` 保持原名；Java 领域模型与 HTTP wire 使用 `externalId` 与 `imageUrl`。不另建视频专用表、作者关联表或额外锁服务。

`VIDEO` 的 `externalId` 要求大写 `BV` 后接 10 位 ASCII 字母或数字；仅剔除首尾 ECMAScript 空白字符，保留大小写且区分大小写。服务端自动生成 `https://www.bilibili.com/video/{BV}`，不抓取 Bilibili 站点，也不校验视频是否存在。AV 号、短链、合集/播放列表、独立分 P 条目、内嵌播放与下载均不在范围内。标题与简介复用相同的 100 / 2000 Unicode 码点上限，默认 3 星。`VIDEO` 无实力等级控件、等级字段或评估免责声明；非空 `levelId` 在服务层与数据库层同时拒绝。

所有推荐写操作均在同一目录事务内校验分类类型是否与条目类型一致，并持有相同的事务级 advisory lock。条目与分类的类型创建后不可更改，跨类型 ID 访问一律拒绝。可选封面复用同一套图片引用与回收台账，前端在横向区域使用 `object-fit: contain` 保持原宽高比；`UP` 与 `VIDEO` 均对已引用图片提供回收保护。

## UP 字段与共享一致性

Bilibili UID 在 `UP` 推荐内必填且唯一，以 1–20 位十进制数字字符串传输，去除前导零归一化，拒绝全零输入。首尾空白判定遵循 OpenAPI ECMAScript 空白字符集（含不间断空格与 BOM），拒绝中间空白与集合外控制字符；拒绝 JSON 数值类型以规避浏览器整数精度丢失。服务端自动生成 `https://space.bilibili.com/<UID>`，不抓取 Bilibili。名称必填（上限 100 Unicode 码点），简介选填（上限 2000 Unicode 码点）；Emoji 等补充平面字符在 API、浏览器校验与 PostgreSQL 中均按 1 个码点计数。

每条推荐至少属于 1 个分类，可归属多个分类并展示全部所属分类。实力评估对 `UP` 选填：`levelId` 为 null 时隐藏等级与免责声明，选定等级时展示站点评估免责声明。初始分类与等级仅由 Flyway 一次性写入，后续由管理员维护。

管理员设定 1–5 整星（默认 3 星），唯一分值投影为 `2 * stars`（2/4/6/8/10）。排序规则为星级降序、原始创建时间降序、ID 稳定破平。编辑保留条目 ID 与创建时间。卡片与详情均包含单调递增的 `version`：新建要求 `expectedVersion` 为 `null`，更新与删除必须携带管理员查看时的 `version`，不一致返回 `409 CREATOR_CONFIG_CONFLICT` 而不覆盖更新数据。删除共享分类也会推进受影响条目的版本号。用户浏览行为不影响评分。

目录由五张表构成：推荐条目表、分类表、条目分类关联表、实力等级表以及站点图片台账表。`V35` 保持不可变迁移；`V36` 移除旧单行 `creator_catalog_lock` 表而不改动目录数据。所有目录写操作均通过既有 creator repository 获取同一个 PostgreSQL 事务级 advisory lock，再按原顺序锁定条目 → 图片。双整数锁键为 `(1464816706, 1)`（命名空间 `WOTB`、creator catalog），与回放文件单 bigint 会话锁命名空间相互隔离。获取锁要求处于活动事务中，事务提交或回滚时在多实例间自动释放。图片解码缩放与对象存储 I/O 均在短目录事务之外执行。UID/BV 唯一性由数据库约束兜底。删除分类会拒绝导致任一条目失去所有分类的操作；删除等级会拒绝仍被引用的等级。上述校验与变更在同一事务内完成，与并发编辑及字典删除互斥。

**部署与锁协议边界**：`V36` 之前的旧行锁与当前事务级 advisory lock 互不协调，切勿混跑两种锁协议的后端实例。在 TX 单实例部署中，`deploy/tx/deploy.sh` 的 Compose `up -d --no-deps --force-recreate business-api` 会先停旧容器再启新容器；若有多实例共用同一数据库，须全部停止旧实例、完成迁移后再统一启动新版本。

## 单次提交图片处理

图片（UP 头像 / 视频封面）均为选填。选择本地图片仅生成浏览器本地预览，取消未提交表单不会产生服务端对象。`UP` 与 `VIDEO` 的新建/更新统一使用单次 multipart 请求：包含 `application/json` 类型的 `payload` 部分，以及仅在替换时提供的单个 `image` 文件，动作由 `payload.imageAction`（`KEEP` / `REPLACE` / `REMOVE`）声明。`payload` 绝不接受对象 key、任意图片 URL、上传者字段或临时图片 ID。

| `imageAction` | `image` 文件 | 效果 |
|---|---|---|
| `KEEP` | 不传 | 保留数据库现有图片；新建条目无图片 |
| `REPLACE` | 恰好 1 个 | 使用本次请求新处理的图片 |
| `REMOVE` | 不传 | 清除当前图片引用 |

非法的 `imageAction` 与文件组合直接拒绝。仅 `content-admin` 可提交图片。保存失败保留浏览器草稿与已选文件以供重试。服务端确认成功后的保存独立于后续目录刷新完成；陈旧的身份或编辑完成回调不会清空更新的草稿。

图片处理器接受 PNG/JPEG，输入上限 10 MiB、单边 16–8192 像素、总像素不超过 2000 万。先校验文件头再进行降采样解码，应用 JPEG EXIF 方向，按比例缩放到最长边 256 像素（不放大小图）并重编码为静态缩略图：含透明通道使用 PNG，不透明使用质量 0.85 的 JPEG。仅存储重编码后的小图字节（≤ 512 KiB）、MIME 类型与 SHA-256，原始元数据全部剥离。校验阶段不会先全尺寸解码大图。联赛直播封面与赛事证据图片校验保持独立不变。

图片上传先提交一条内部 `PENDING` 预留记录，随后执行有界对象 PUT，再转为 `READY`；压缩与对象传输不持有目录/条目锁。最终目录事务复核引用并绑定图片；若事务失败则留下未引用台账条目交由定期回收，绝不在失败或结果不明的提交后立即执行不安全的外部删除。替换、清除或删除条目仅解除旧图引用，不删除仍被其他条目引用的对象。

公开图片读取接口 `/api/creators/avatars/{id}` 仅返回仍被引用的 `READY` 图片：最多读取 512 KiB 并校验存储大小、哈希与可信内容类型，不在每次 GET 时重新解码缩略图；返回 ETag、`nosniff` 与 5 分钟浏览器缓存。卡片图片采用懒加载。

## 对象存储与回收

对象存储由 `wotb.images.provider`（环境变量 `BUSINESS_IMAGE_PROVIDER`，默认 `cos`，支持显式切换为 `oss`）选择。默认 COS 复用 `BROADCAST_COS_BUCKET/REGION/SECRET_ID/SECRET_KEY`，`CREATOR_AVATAR_COS_PREFIX` 默认为 `creator-avatars/` 且必须与联赛封面目录前缀不同；切换为 `oss` 时读取 `BUSINESS_OSS_*` 配置。存储桶保持私有且不开启版本控制，匿名浏览统一经由只读 API，不开放公共桶 ACL，也不引入额外 CDN；凭据需具备两个命名空间的 Put/Get/Delete 权限。运维细节见 [私有图片存储运维说明](../operations/league-broadcast-covers.md)。

缺少对象存储配置仅禁用图片替换，无图创建、`KEEP` 与 `REMOVE` 仍可独立使用。管理元数据响应返回类型字典与 `imageUploadsAvailable`，不提供可编辑的配置/阈值端点。

回收任务在 `Asia/Hong_Kong`（UTC+8）每日 04:00 执行，每次最多处理 100 条连续未引用满 24 小时的预留记录（常规回收耗时约 24–48 小时，积压、停机或存储故障可能延长）。每条删除均加锁并复核图片状态与引用计数；失败保留台账并轮转到后续候选之后。多实例可安全并行触发同一回收任务，无需额外调度服务或 exact-once 任务注册表。

回收任务只操作推荐图片命名空间内的规范 UUID key。对象已不存在时视为已删除；存储报错保留台账以待下次重试。变更前缀前须迁移或退役旧对象与预留记录。生产桶权限须在部署时核验；常规自动化测试使用 fake 存储实现。

## API 边界与独立部署

唯一推荐 API 由 `/api/health` 的 `recommendations-v1` 能力标记声明。客户端使用 `/api/recommendations` 与 `/api/admin/recommendations`：列表与管理读写/删除均须传入 `type`；公开 `/api/recommendations/categories` 一次返回两种类型当前有数据的分类快照。分类项含 `type`，卡片与详情使用 `externalId` 与 `imageUrl`，卡片另提供 `targetUrl`。管理元数据包含 `type`、`categories`、`levels` 与 `imageUploadsAvailable`（`VIDEO` 的 `levels` 为空数组）。multipart 保存使用 `payload` 与可选 `image`，以 `imageAction`（`KEEP`/`REPLACE`/`REMOVE`）及 `expectedVersion` 控制并发。UP 专属等级管理路径为 `/api/admin/recommendations/levels` 与 `/api/admin/recommendations/levels/{id}`。既有图片读取路径 `/api/creators/avatars/{id}` 同时服务 UP 头像与视频封面。

旧 UP-only 目录与管理路由、DTO 投影及前端降级路径已移除。`VIDEO` 外部 ID 冲突返回 `409 RECOMMENDATION_ID_ALREADY_EXISTS`，`UP` UID 冲突继续返回 `409 CREATOR_UID_ALREADY_EXISTS`。

后端缺失 `recommendations-v1` 能力时不作旧协议降级：公开与管理入口均不可用，且不发出推荐目录请求。升级部署时须先部署并验证后端再发布前端；数据库中存在 `VIDEO` 数据后，如需回滚必须回滚至支持类型隔离的兼容后端版本，切勿反转已有 Flyway 迁移或删除数据。

匿名 `/api/health` 保留 `status` 与 `tanks`，推荐能力仅声明 `recommendations-v1`，健康检查本身不查询推荐表。公开菜单可见性由有数据的分类快照驱动，而非仅看技术能力标记。后端不可用时直接访问深链会展示可重试的可用性提示，不发目录请求。

`AppShell` 持有唯一共享的公开分类快照以及有界、合并的健康检查与分类读取，在首次加载、网络恢复、窗口重新聚焦、手动刷新/重试及管理员写操作确认后刷新，不做后台轮询或持久缓存。写确认会使写入前的在途读取失效；瞬时读取失败保留上次成功快照与现有草稿，写成功不受后续刷新失败影响。私有管理元数据绝不进入公开快照。其他会话的变更在下一次成功刷新后可见，不做实时推送。

公开分类端点使用单条命中现有索引的 `EXISTS` 查询，不区分调用者角色；管理元数据返回所请求类型的完整字典，无需额外表、计数器、定时任务或外部缓存。

## 契约与验证

`contracts/http/openapi.yaml` 是唯一 HTTP wire 事实源。`UP` 与 `VIDEO` 统一使用 `/api/recommendations` 与 `/api/admin/recommendations`，仅图片读取 URL 保留 `/api/creators/avatars/{id}` 前缀。没有独立的临时上传/释放、收藏或评分阈值端点。

生成的 TypeScript/Ajv validator、fixture、MockMvc 序列化与权限测试覆盖契约层；真实 PostgreSQL 集成测试覆盖 UID/BV 唯一性、目录事务锁、引用保护与回收竞态；图片测试覆盖尺寸边界、透明/不透明输入、全部 EXIF 方向与小图产出；前端测试覆盖单次提交图片处理、失败草稿保留、管理员身份切换、分类筛选与导航；浏览器矩阵覆盖多种 UI Profile 与三种视口断点。
