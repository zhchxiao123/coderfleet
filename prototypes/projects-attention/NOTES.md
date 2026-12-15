# 项目页「需要处理」

真实界面（`node-app/ui`）+ 假后端（`mock.js`），项目和账号仿照真实工作区。
`node build.mjs` → `projects.html`；加 `--stock` → main 上的现状（`projects-stock.html`）。
截图：`PLAYWRIGHT_MODULE=$(npm root -g)/playwright node shot.cjs $PWD/projects.html $PWD/after.png`。
