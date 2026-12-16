# 领航工作区验收记录

2026-12-16 · [完整方案](lead-workspace.md) · [操作说明](../jobs.md)

## 验收结果

Mac 上从本地源码启动的 CoderFleet 已重启，最终健康检查返回 `0.6.0+9df6c00ea983`。测试通过本机正式后端接口发起，使用已配置的领航模型和测试项目的 Codex 执行对话。桌面页面另用 Chromium 渲染测试覆盖，手机与 iPad 用 Flutter 布局和交互测试覆盖。没有在实体手机上安装版本。

独立项目 `leadcheck0441741` 在 Mac 的 `~/leadcheck0441741`。Git 初始提交为 `b635c12`，没有远端。四笔委托各有一个执行对话，最终四笔均已完成，项目相关的未处理卡片和未确认事项均为零。原有 15 条任务仍在。测试容器已停止，保留项目、任务、三条分支和工作树以便复查。项目巡查已关闭，临时经验已删除。

| 场景 | 测试任务 | 结果 |
| --- | --- | --- |
| 数量漏乘 | `8ecaa62f467b` | 首次交回时 5 项已通过，旧核对指令仍要求额外复审。修复后在同一提交上手动发起一次重新核对。处理旧补证提醒后，重启验证自动收尾。独立复审 0 次。 |
| 独立新增商品计数 | `b4e7611ee3eb` | 从委托到自动完成约 165 秒。1 个执行回合，1 轮自动推进，0 次独立复审，5 项验收通过。没有人工介入。 |
| 只读核对主分支 | `63da1255-3ce3-40b3` | 从稍后启动。执行中接管、暂停自动推进、交还、恢复，原执行继续。3 项技术证据通过，用户验收单列。核对实测结果后代测试用户点确认，重复提交返回 409。 |
| 独立新增 units 求和 | `b04759afca39` | 1 个执行回合，1 轮自动推进，5 项验收通过，0 次独立复审，自动完成，未额外生成报告。 |

### 两次同类小任务的实际耗时

时间取自同一台 Mac 的用户消息、执行回合结束和任务完成记录，均为 UTC。两次都从同一个 main 提交创建本地分支，只新增 1 个文件、3 行代码，用 Node 断言空数组和两个元素的求和。

| 内容 | 领航收到 | 执行结束 | 自动完成 | 交回后耗时 | 全程 |
| --- | --- | --- | --- | --- | --- |
| count 基线 | 03:14:33.133 | 03:15:46.742 | 03:17:18.600 | 91.858 秒 | 165.467 秒 |
| units 复测 | 03:47:19.867 | 03:48:29.233 | 03:49:06.643 | 37.410 秒 | 106.776 秒 |

复测比基线少用 58.691 秒，其中 54.448 秒来自交回之后。旧版核对记录包含读取对话、运行 7 次命令和写文件。新版先预读一次 Git 差异，模型另运行 4 次命令，其中包括独立运行断言，无重复读取对话或另写报告。复测仍有重复的 Git 检查。每个版本只有一个样本，模型响应时间会波动，无法推断平均耗时。任务预算轮数也不等于模型调用次数。

## 桌面对话筛选与交付核对复测

对话页曾依赖旧任务页的按钮样式，删掉旧样式后出现原生按钮边框。筛选栏现有独立样式，项目计数、项目菜单和对话列表都按选中的来源过滤。刷新时保留焦点。

在 Chromium 打开桌面应用的 `ui/index.html`，用两条示例数据分别代表受派和自主发起的对话。浅色和深色各测试 220、328 像素栏宽，依次点击「全部」「领航派发」「我发起的」，每次刷新后检查列表及项目计数依次为 2、1、1，焦点和选中项仍相同。自动化布局回归另覆盖默认 264 像素。可查看[浅色截图](../../prototypes/lead-workspace/chat-light.png)和[深色截图](../../prototypes/lead-workspace/chat-dark.png)。

小范围本地分支在符合条件时预读当前提交差异和最后一轮执行记录。隔离测试用真实 Git 仓库，检出 research，从 main 分支派发，验证核对拿到正确提交和基点，只核对一轮。明确要求复审时未预读。敏感文件、错版路径、读取失败、二进制和超限内容均不能作为预读证据。此测试使用模拟执行者与模型，验证路径正确性，不测模型延迟。

## 实测发现与修复

- 原整体核对要求所有分支都有复审记录。现在它读取系统对当前候选版本的判断。允许省略复审时可以引用原始差异和测试输出。缺失的必要证据、未通过的必要复审仍会阻止自动交付。
- 只交本地分支的任务在核对和补证阶段曾提示合并。页面与派发回执现在区分交付分支与合并目标，详情显示本地分支和提交。
- 选择「我去看」后旧补证提醒会留在后台。成功核对同一版本后，相关提醒退出待办，重启后也能恢复。操作授权与合并审批各自独立。
- 连续追问进度曾改变要求。实际追问「现在进度怎么样？还有哪些问题没有解决？预计还需要做哪些工作？」后版本和清单均未变。另问「这个频道有哪些任务？」得到答复，频道任务数维持 3。
- 首次派发保留已写入计划的清单。系统将单独的人工验收步骤交由用户确认。确认前模型不能代为通过该步骤。停止后不能自动交付或被误列为待验收，恢复后才可继续。
- 项目经验已验证保存、修改、过期版本拒绝、删除。仅本地巡查验证了同项目依赖、自依赖拒绝、撤销。真实测试项目没有使用外部 PR、推送、合并或部署。

## 在 Mac 上复查

打开「任务」的「历史」，选项目频道 `leadcheck0441741`。进入「交付与验收」看逐项证据，再从「执行对话」查看原始记录。三条分支从同一个主分支分别创建。

| 提交 | 分支 | 独立复验 |
| --- | --- | --- |
| `7bd258a` | `cf/total-mjs-export-functio-1a1c` | 只改 total.mjs。quantity 得到 11，empty cart 得到 0。 |
| `4d3886a` | `cf/main-count-mjs-1-main-he-76d3` | 只新增 count.mjs。空数组返回 0，数量 2 和 3 相加得到 5。 |
| `60679ef` | `cf/main-units-mjs-1-main-he-97d2` | 只新增 units.mjs。两条独立断言通过，原分支提交不变。 |

以下命令只读测试仓库，无需切换分支。最后一条在主分支预期失败 1 项，证明原始问题仍保留在基线。

```bash
cd ~/leadcheck0441741
git status --short --untracked-files=no
git rev-parse --short main
git diff --name-only main 7bd258a
git diff --name-only main 4d3886a
git diff --name-only main 60679ef
(cd .coderfleet-work/97d2cf81 && node --input-type=module -e "
import assert from 'node:assert/strict'
import {totalUnits} from './units.mjs'
assert.equal(totalUnits([]), 0)
assert.equal(totalUnits([{units:2},{units:3}]), 5)
console.log('2/2 passed')
")
(cd .coderfleet-work/1a1cc958 && node --test total.test.mjs)
(cd .coderfleet-work/76d37dbb && node --input-type=module -e "
import assert from 'node:assert/strict'
import {itemCount} from './count.mjs'
assert.equal(itemCount([]), 0)
assert.equal(itemCount([{count:2},{count:3}]), 5)
console.log('2/2 passed')
")
node --test total.test.mjs
```

## 自动回归与复现

- Node.js 22.23.5 构建成功。桌面、后端和机器助手共 668 项，667 通过，0 失败。测试环境缺少 OpenSSH 服务端，远程安装隧道用例跳过。首次普通环境运行时，宿主机安装的 agy 被模拟容器意外发现。最终在 Linux 限定 PATH，保持「容器缺少 agy」测试的前提。
- Flutter 全项目分析通过。默认套件 237 通过，7 个按环境开启的用例跳过。随后启用这些用例，截图与交付套件 15 项通过，其中包括前述 7 项。共生成 32 张测试截图。Flutter 使用独立临时副本，避免覆盖 Mac 的依赖路径。
- 过期合并决定、拒绝授权、分支复审、归档恢复、PR 与 CI 状态变化、重试和去重通过隔离集成测试或模拟服务验证。测试夹具在临时 Git 仓库内执行合并，没有操作用户项目的分支。

以下命令在仓库根目录执行。Node 依赖和 Flutter SDK 需已就绪。PATH 设置适用于 Node 位于 /usr/bin 的 Linux 测试环境。截图中的模拟模型和测试文件仅用于回放。

```bash
set -e
out=$(mktemp -d)
mkdir -p "$out/shots"
(
  cd node-app
  npm run build
  PATH=/usr/bin:/bin CF_DELIVERY_DUMP="$out" node --test --test-concurrency=2 test/*.test.mjs helper/test/*.test.mjs
)
mkdir "$out/mobile"
cp -R mobile/lib mobile/test mobile/pubspec.yaml mobile/pubspec.lock "$out/mobile/"
if [ -d mobile/assets ]; then cp -R mobile/assets "$out/mobile/"; fi
if [ -f mobile/analysis_options.yaml ]; then cp mobile/analysis_options.yaml "$out/mobile/"; fi
(
  cd "$out/mobile"
  flutter pub get
  flutter analyze --no-pub
  LEAD_LOOK_SHOTS="$out/shots" CF_DELIVERY_DUMP="$out" CF_DELIVERY_SHOTS="$out/shots" \
    flutter test --no-pub --reporter expanded --concurrency=4
)
```
