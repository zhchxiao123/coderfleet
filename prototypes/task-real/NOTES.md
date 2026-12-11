# 任务页原型：真实界面，只去掉复审（用完即删）

**要回答的问题**：把「复审」这类写死在后端的流程换成干活规矩（skill）之后，界面会变成什么样。
答案：几乎不变。方案见 `docs/plans/done-by-skill.md`。

做法和 `prototypes/lead-v3/` 一样：真实 App 的界面文件（`node-app/ui`）原样加载，后端用 `mock.js` 顶替。
`taskboard.proto.js` 是 `node-app/ui/js/taskboard.js` 的副本，只改了两处：

1. 派发上的分支活不再有「复审中」「复审通过，等你收下」，做完就是「做完了，等你看」。
2. 派发对话框里「在独立分支上做」的说明，从「做完自动再审一遍」改成「按干活规矩做，交回前它自己查一遍」。

- `skill/`：干活规矩初稿，只用现有的四个工具（show / progress / check / done）。
- `node build.mjs` → `../coderfleet-task-prototype.html`；加 `--stock` → 现状页，对比用。
- `PLAYWRIGHT_BROWSERS_PATH=/opt/playwright-browsers PLAYWRIGHT_MODULE=$(npm root -g)/playwright node check.mjs`：把整条路径点一遍，截图到 `shots/`。
- 右下角「模拟：AI 走下一步」代替真实的执行者，只对「修复双端消息时间」有效。

**结论**：等用户看过后填。
