# 独立任务模块原型（桌面端 + 手机端）

按 `docs/plans/task-module-design.md` 做的：任务不靠任何对话，自己就能新建、编辑、跟踪和完成。
状态只在有人改的时候变，不自动推算。接入领航或对话是以后的可选能力，这版不做。
旧原型 `prototypes/task-board/`（接在对话上的那版）原样留着当对照。

- `index.html`：试用路径，加上两端并排（同一份状态）
- `desktop.html`：图标栏「任务」+ 列表 + 详情，字段直接点着改
- `mobile.html`：首页顶栏「任务」图标 → 列表 → 详情，编辑都走底部面板
- `shared.js`：假数据、两端共用的规则和全部操作；`style.css`：配色抄自 theme.css / theme.dart
- `check.mjs`：1440 和 390 宽点一遍并断言，截图到 `shots/`

打开：直接双击 `index.html`，或 `python3 -m http.server` 后访问。
检查：`PLAYWRIGHT_BROWSERS_PATH=/opt/playwright-browsers PLAYWRIGHT_MODULE=$(npm root -g)/playwright node check.mjs`

没做 / 没验证：深色模式；真机（只用 Chromium 模拟 390×844）；拖拽排序（用上移 / 下移代替）；
截止时间、子任务、优先级（方案里放到以后）。时间按北京时间写死，「现在」是 11-30 17:52。
