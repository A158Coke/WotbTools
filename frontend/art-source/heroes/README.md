# 板块主视觉 · 原图

11 张板块横幅主视觉的**原始素材**（1672×941，16:9），由 AI 图像生成 + 真实 WoTB 十级车型参考融合生成。不分季节，运行时叠当前主题遮罩。主体在右半边、竖直居中；左侧留给标题。其中除 `hero-techtree.webp` 当前未被科技树页面挂载外，其余 10 张为现行分区主视觉（唯一映射表见 `frontend/src/shared/sectionHeroes.ts`）。

| 文件 | 画面 | 车辆 | 页面 |
|---|---|---|---|
| hero-hof.webp | 大理石殿堂、石台展示 | M48 Patton | 名人堂、百战 |
| hero-mark3.webp | 炮管三道白环特写 | AC Teichos | 三环 |
| hero-replay.webp | 战场 + 全息弹道线 | 116-F3 | 回放工作台（2D / 3D / 射击 / AI 复盘） |
| hero-tankopedia.webp | 博物馆机库 + 蓝图测量线 | FV215b 183 | 坦克百科 |
| hero-techtree.webp | 设计局研发树 | Lion | 科技树（当前未挂载：`AgentTechTree.vue` 使用单行标题栏，`sectionHeroes.ts` 未登记 `techtree`） |
| hero-maps.webp | 高空俯瞰地形 | — | 地图预览 |
| hero-events.webp | 电竞舞台 + 奖杯 | FV215b | 赛事积分、联赛直播 |
| hero-community.webp | 创作者车库摄影棚 | BZT-70 | 创作者 / 推荐、联系、更多、安卓下载、赞助 |
| hero-profile.webp | 车长私人车库 | WZ-111 5A | 个人页 |
| hero-docs.webp | 档案室 + 比例模型 | WZ-113 | 更新历史、技术演进、评分说明 |
| hero-admin.webp | 指挥中心 | — | 管理后台、赛事积分配置 / 后台、创作者配置、名人堂后台 |

本目录不进入构建产物；运行时版本由处理脚本输出到 `frontend/src/assets/theme/`。
