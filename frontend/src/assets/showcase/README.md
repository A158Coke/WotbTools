# WotBTools Showcase Assets

本目录保留早期页面现代化阶段的视觉设计参考素材（各子目录下的 `*-v1.webp` 与 `*-bg-v*.svg`），不参与业务事实、地图坐标、车辆型号、战绩或 AI 证据判断。

## 当前状态

- 原 Showcase / Classic 双档主题过渡期资源已退出生产运行；本目录下的全部图片与 SVG 当前在 SPA 运行时、CSS 与构建产物中均为 **0 引用**，仅留作设计参考。
- 现行四季主题（`spring` / `summer` / `autumn` / `winter`）的主视觉、全站环境背景与分区横幅运行时素材统一位于 `frontend/src/assets/theme/`（由 `frontend/art-source/` 经构建脚本产出），首页封面与全站环境背景按 [`docs/frontend/design-language.md`](../../../../docs/frontend/design-language.md) §2 的装饰插槽与语义 token 渲染。

## 维护约定

1. 装饰性视觉素材不得替代真实 UI、按钮、数据或交互状态，且须具备合法来源。
2. 新增或替换生产运行时主题 / 分区视觉素材应更新 `frontend/art-source/` 与 `frontend/src/assets/theme/` 的对应构建管线，并在四季主题（春 / 夏 / 秋 / 冬）及 Desktop / Tablet / Mobile 三档视口下核验裁切、对比度、焦点与操作可读性。
3. 任何新增装饰插槽须遵循 `docs/frontend/design-language.md` §2 的装饰插槽与对比度规则。
