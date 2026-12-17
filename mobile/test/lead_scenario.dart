// A 领航 thread with every situation the page must show well, used by the thread tests and the screenshots: an ordinary question,
// a task created from colloquial words and finished (its report as long as a real one), tasks running side by side with updates of
// their own, messages sent one after another, a card that waits for approval, a choice, a failed and a paused task, what 领航 settled
// by itself, and work going on in the background.
import 'package:coderfleet_mobile/src/clock.dart';

import 'fake_backend.dart';

/// What the scenario put in, for tests to find by name.
typedef LeadScenario = ({Map<String, dynamic> build, Map<String, dynamic> readme, Map<String, dynamic> login, Map<String, dynamic> docs});

/// The finished task's report, as long as the one in the user's screenshot.
const scenarioReport = 'iOS 测试包 0.6.0（构建号 938）已经传上 TestFlight。基于本地 main 的 HEAD ea48fda，版本号 0.6.0 没改，构建号 938 没重复用过；'
    '你在 Mac 的 Xcode 重新登录 Apple 账号后，对话用之前打好的包重跑导出上传，退出码 0，`Upload succeeded`，Apple 回复「Uploaded package is processing」。'
    '仓库没动：没有新提交、tag、stash、推送，pubspec 仍是 0.6.0+776。接下来请你在 App Store Connect / TestFlight 里看 938 处理完没有、能不能装，'
    '并把它加到内部测试组（容器里没有 App Store Connect API key，这两步做不了）。Apple 提示 2027 年 4 月起上传要改用 iOS 27 SDK，这次不受影响。';

LeadScenario seedLeadScenario(FakeBackend b, {bool background = true}) {
  final now = currentTime();
  String at(int minutes) => now.subtract(Duration(minutes: minutes)).toUtc().toIso8601String();
  final build = b.conversation('coderfleet', '构建并上传 CoderFleet iOS 测试版至 TestFlight', updatedAt: now.subtract(const Duration(minutes: 50)));
  final readme = b.conversation('coderfleet', '更新 README 安装步骤', status: 'running', updatedAt: now.subtract(const Duration(minutes: 3)));
  final login = b.conversation('reminis-app', '登录页按设计稿改版', status: 'running', attention: true, updatedAt: now.subtract(const Duration(minutes: 2)));
  final docs = b.conversation('coderfleet', '补部署文档', status: 'failed', updatedAt: now.subtract(const Duration(minutes: 20)));
  Map<String, dynamic> about(Map<String, dynamic> c, int minutes) =>
      {'conversationId': c['id'], 'conversation': c['name'], 'projectId': c['projectId'], 'turnId': 't-${c['id']}', 'at': at(minutes)};
  b.lead = {
    'configured': true, 'model': 'demo', 'enabled': true, 'manual': <String>[], 'rest': 0, 'working': null, 'draft': '', 'step': '', 'run': null,
    'going': [
      if (background) ...[
        {'run': 'e1', 'label': '这一轮结束了', 'conversationId': readme['id'], 'conversation': readme['name'], 'projectId': 'coderfleet', 'taskId': 'tReadme', 'task': 'README 安装步骤', 'channel': '',
          'step': '正在读取对话', 'steps': [{'id': 'g1', 'title': '读取对话', 'target': '「${readme['name']}」', 'status': 'running'}]},
        {'run': 'e2', 'label': '在核对', 'conversationId': login['id'], 'conversation': login['name'], 'projectId': 'reminis-app', 'taskId': 'tLogin', 'task': '登录页改版', 'channel': '',
          'step': '运行测试', 'steps': <Map<String, dynamic>>[]},
      ],
    ],
    'watching': [
      {'id': login['id'], 'name': login['name'], 'projectId': 'reminis-app', 'account': 'claude-1', 'status': 'waiting', 'note': '等你批准', 'at': at(2)},
      {'id': readme['id'], 'name': readme['name'], 'projectId': 'coderfleet', 'account': 'codex-1', 'status': 'running', 'note': '', 'at': ''},
    ],
    'board': {
      'channels': [{'id': 'project:coderfleet', 'name': 'coderfleet', 'automatic': true, 'projects': ['coderfleet']},
        {'id': 'project:reminis-app', 'name': 'reminis-app', 'automatic': true, 'projects': ['reminis-app']}],
      'accounts': {'coderfleet': ['claude-1']},
      // Statuses and labels as lead-board.ts gives them: status run / wait / held / done, label PHASE_LABELS, 已暂停 / 执行失败 for a held one, or 已完成; activity apart.
      'tasks': [
        {'id': 'tBuild', 'title': 'iOS 测试版上传 TestFlight', 'goal': '发到对应的项目里面去里面可以做', 'channel': 'project:coderfleet', 'status': 'done', 'phase': 'done', 'label': '已完成',
          'state': 'done', 'line': '938 已上传，等 Apple 处理', 'summary': scenarioReport, 'updated': at(48), 'conversations': [build['id']],
          'steps': [{'text': '打包', 'state': 'done'}, {'text': '上传', 'state': 'done'}, {'text': '核对', 'state': 'done'}],
          'workers': [{'id': build['id'], 'name': build['name'], 'project': 'coderfleet', 'state': 'review'}]},
        {'id': 'tReadme', 'title': 'README 安装步骤改中文', 'channel': 'project:coderfleet', 'status': 'run', 'phase': 'work', 'label': '正在做', 'state': 'active',
          'line': '第 2 步：改安装命令', 'updated': at(3), 'conversations': [readme['id']],
          'steps': [{'text': '读现有步骤', 'state': 'done'}, {'text': '改安装命令', 'state': 'doing'}, {'text': '核对', 'state': ''}],
          'workers': [{'id': readme['id'], 'name': readme['name'], 'project': 'coderfleet', 'state': 'run'}]},
        {'id': 'tLogin', 'title': '登录页改版', 'channel': 'project:reminis-app', 'status': 'wait', 'phase': 'ask', 'label': '等你决定', 'activity': '等待决定', 'state': 'active', 'needsDecision': true,
          'line': '要推送到 main，等你批准', 'updated': at(2), 'conversations': [login['id']],
          'steps': [{'text': '按设计稿改', 'state': 'done'}, {'text': '推送', 'state': 'you'}],
          'workers': [{'id': login['id'], 'name': login['name'], 'project': 'reminis-app', 'state': 'run'}]},
        {'id': 'tCard', 'title': '卡片展开跳动', 'channel': 'project:coderfleet', 'status': 'wait', 'phase': 'ask', 'label': '等你决定', 'state': 'active', 'needsDecision': true,
          'line': '修法有两种，等你选', 'updated': at(6)},
        {'id': 'tDocs', 'title': '部署文档补全', 'channel': 'project:coderfleet', 'status': 'held', 'phase': 'held', 'label': '执行失败', 'failed': true, 'activity': '已阻塞', 'state': 'active',
          'line': '构建脚本找不到 docs/ 目录', 'updated': at(20), 'conversations': [docs['id']],
          'workers': [{'id': docs['id'], 'name': docs['name'], 'project': 'coderfleet', 'state': 'failed', 'failure': '构建脚本找不到 docs/ 目录'}]},
        {'id': 'tBudget', 'title': '依赖升级到 undici 7', 'channel': 'project:coderfleet', 'status': 'held', 'phase': 'held', 'label': '已暂停', 'activity': '已暂停', 'state': 'active', 'paused': true,
          'line': '自动推进用完了 12 轮', 'updated': at(15)},
      ],
    },
  };
  b.leadItems.addAll([
    // A task from colloquial words; its conversation opened; the report when it was done (as long as the real one).
    {'id': 'u1', 'type': 'user', 'text': '帮我把 iOS 测试版打包传到 TestFlight，发到对应的项目里面去里面可以做', 'at': at(60)},
    {'id': 'l1', 'type': 'lead', 'requestId': 'u1', 'run': 'r1', 'taskId': 'tBuild', 'text': '好，派给 coderfleet 了：在独立分支上打包、上传，传完我核对再告诉你。', 'at': at(58)},
    {'id': 'd1', 'type': 'did', 'action': 'start', 'run': 'r1', 'taskId': 'tBuild', ...about(build, 59), 'asked': '', 'said': '打包 CoderFleet iOS 测试版并上传 TestFlight，构建号用下一个没用过的。',
      'reason': '用户交代的', 'undo': '', 'undone': false, 'evidence': <Map<String, dynamic>>[]},
    {'id': 'l2', 'type': 'lead', 'taskId': 'tBuild', 'threadRole': 'update', 'text': scenarioReport, 'at': at(48),
      'steps': [{'id': 'k1', 'title': '读取对话', 'target': '「${build['name']}」', 'status': 'completed'}]},
    // An ordinary question and its answer.
    {'id': 'u2', 'type': 'user', 'text': '现在都在忙什么？', 'at': at(30)},
    {'id': 'l3', 'type': 'lead', 'requestId': 'u2', 'text': '手上 4 件：\n\n- **README 安装步骤** 在改，第 2 步\n- **登录页改版** 等你批准推送\n- **卡片展开跳动** 等你选修法\n- **部署文档** 失败了，我在看原因', 'at': at(29)},
    // Sent one after another: the second taken in by the run on the first.
    {'id': 'u3', 'type': 'user', 'text': '顺便把 README 的安装步骤也更新一下', 'at': at(12)},
    {'id': 'u4', 'type': 'user', 'text': '用中文写，命令保持原样', 'into': 'u3', 'at': at(12)},
    {'id': 'l4', 'type': 'lead', 'requestId': 'u3', 'run': 'r4', 'taskId': 'tReadme', 'text': '收到，两句一起办：README 的安装步骤改成中文，命令不动。', 'at': at(10)},
    {'id': 'd4', 'type': 'did', 'action': 'start', 'run': 'r4', 'taskId': 'tReadme', ...about(readme, 11), 'asked': '', 'said': 'README 的安装步骤改成中文，命令保持原样。',
      'reason': '用户交代的', 'undo': 'archive', 'undone': false, 'evidence': <Map<String, dynamic>>[]},
    // Background updates on a running task: the latest shows, the earlier fold.
    {'id': 'l5', 'type': 'lead', 'taskId': 'tReadme', 'threadRole': 'update', 'text': '读完现有步骤了，一共 6 步。', 'at': at(8)},
    {'id': 'l6', 'type': 'lead', 'taskId': 'tReadme', 'threadRole': 'update', 'text': '在改第 2 步的安装命令说明。', 'at': at(4)},
    // A task held two ways: a round of it failed, and one the user paused (the chips say 执行失败 / 已暂停).
    {'id': 'l7', 'type': 'lead', 'taskId': 'tDocs', 'threadRole': 'update', 'text': '部署文档这一轮没做成：构建脚本找不到 docs/ 目录。', 'at': at(19)},
    {'id': 'l8', 'type': 'lead', 'taskId': 'tBudget', 'threadRole': 'update', 'text': '依赖升级先停在这里，等你说接着推进。', 'at': at(14)},
    // What 领航 settled itself.
    {'id': 's1', 'type': 'seen', ...about(build, 7)},
    {'id': 'a0', 'type': 'did', 'action': 'approve', ...about(readme, 6), 'asked': 'npm test', 'said': '', 'reason': '只是跑测试', 'undo': '', 'undone': false, 'evidence': <Map<String, dynamic>>[]},
    // A settled card.
    {'id': 'a5', 'type': 'ask', 'kind': 'approval', 'taskId': 'tReadme', ...about(readme, 6), 'asked': '要删除 dist/', 'quote': '', 'why': '删除一律问你', 'lean': '', 'options': ['批准', '拒绝'],
      'free': false, 'evidence': <Map<String, dynamic>>[], 'resolved': {'answer': '拒绝', 'by': 'user', 'at': at(5)}},
    // Waiting: a choice, an approval, a failure, a paused task.
    {'id': 'q1', 'type': 'ask', 'kind': 'question', 'taskId': 'tCard', 'conversationId': '', 'conversation': '卡片展开跳动', 'projectId': 'coderfleet', 'turnId': '', 'at': at(6),
      'title': '卡片展开的跳动，选一种修法', 'asked': '原因找到了：展开时高度动画和列表重排抢了一帧。A 先量好高度再动画；B 去掉高度动画。', 'why': '',
      'lean': 'A 保留了你之前认可的展开动效', 'options': ['A 先量高度', 'B 去掉动画'], 'free': true, 'evidence': <Map<String, dynamic>>[], 'resolved': null},
    {'id': 'a1', 'type': 'ask', 'kind': 'approval', 'taskId': 'tLogin', ...about(login, 2), 'asked': '要执行 git push origin main', 'quote': '', 'why': '推送一律问你', 'lean': '',
      'options': ['批准', '拒绝'], 'free': false, 'evidence': <Map<String, dynamic>>[], 'resolved': null},
    {'id': 'f1', 'type': 'ask', 'kind': 'failed', 'taskId': 'tDocs', ...about(docs, 20), 'asked': '构建脚本找不到 docs/ 目录，这一轮停了', 'why': '', 'lean': '我倾向让它先建目录再重试',
      'options': ['让它重试', '我去看'], 'free': true, 'evidence': <Map<String, dynamic>>[], 'resolved': null},
    {'id': 'bq1', 'type': 'ask', 'kind': 'budget', 'taskId': 'tBudget', 'conversationId': '', 'conversation': '依赖升级到 undici 7', 'projectId': 'coderfleet', 'turnId': '', 'at': at(15),
      'title': '「依赖升级到 undici 7」的自动推进用完了，要不要接着推进？', 'asked': '已经自己推进了 12 轮，还没做完。', 'why': '每件任务有个预算', 'lean': '',
      'options': ['再给 12 轮', '先停下'], 'free': false, 'evidence': <Map<String, dynamic>>[], 'resolved': null},
  ]);
  // The thread in time order (the cards above were written out of it).
  b.leadItems.sort((x, y) => '${x['at']}'.compareTo('${y['at']}'));
  return (build: build, readme: readme, login: login, docs: docs);
}

/// A reply with long words and a long unbroken line (a path), for wrapping.
void addLongReply(FakeBackend b) {
  b.leadItems.add({'id': 'u9', 'type': 'user', 'text': '${'把这个问题完整地说清楚，越细越好，' * 4}还有 /Users/someone/Library/Developer/Xcode/DerivedData/CoderFleet-abcdefghijklmnop/Build/Products 这个目录是不是该清掉？',
    'at': currentTime().toUtc().toIso8601String()});
  b.leadItems.add({'id': 'l9', 'type': 'lead', 'requestId': 'u9', 'at': currentTime().toUtc().toIso8601String(),
    'text': '${'这一段是很长的说明，用来看换行和行距在窄屏上是否舒服。' * 6}\n\n```\nrm -rf ~/Library/Developer/Xcode/DerivedData/CoderFleet-abcdefghijklmnop/Build/Products/Release-iphoneos\n```\n\n可以清，下次构建会重新生成。'});
}

/// An afternoon in which a task moved on mostly by itself, as the backend hands it over after the quiet-thread rules
/// (lead-routing.ts `threadRole`): cards closed away from the card (answered in the conversation, moved past by 领航), words
/// kept for the task's record only, a card the user only went to look at, an approval nobody answered in time (`alert`), a
/// decision of two questions, a 记住？ already settled, and the task's latest words. Replaces the thread of [seedLeadScenario].
void seedQuietAfternoon(FakeBackend b) {
  final now = currentTime();
  String at(int minutes) => now.subtract(Duration(minutes: minutes)).toUtc().toIso8601String();
  final login = b.conversations.firstWhere((c) => c['name'] == '登录页按设计稿改版');
  Map<String, dynamic> card(String id, int minutes, Map<String, dynamic> extra) => {'id': id, 'type': 'ask', 'at': at(minutes), 'conversationId': login['id'], 'conversation': login['name'], 'projectId': 'reminis-app',
    'kind': 'finished', 'key': id, 'turnId': 't$id', 'asked': '这一轮结束了', 'why': '', 'lean': '', 'options': ['我去看'], 'evidence': <Map<String, dynamic>>[], 'free': true, 'threadRole': 'main', ...extra};
  b.leadItems..clear()..addAll([
    {'id': 'u', 'type': 'user', 'at': at(60), 'text': '把登录页按设计稿改一下', 'threadRole': 'main'},
    {'id': 'r', 'type': 'lead', 'at': at(59), 'requestId': 'u', 'text': '好，派给 reminis-app 去改。', 'threadRole': 'main'},
    // Closed with no answer on them, none of them shown: answered in the conversation, moved past by 领航, approved there.
    card('e1', 50, {'resolved': {'at': at(45), 'answer': '', 'by': 'elsewhere', 'how': 'you'}, 'threadRole': 'activity'}),
    card('e2', 49, {'resolved': {'at': at(45), 'answer': '', 'by': 'elsewhere', 'how': 'lead'}, 'threadRole': 'activity'}),
    // Nobody answered in time: the operation did not run, and that is said.
    card('late', 40, {'kind': 'approval', 'asked': 'Bash：rm -rf ~/rb-base', 'why': '要删除整个目录：~/rb-base', 'options': ['批准', '拒绝', '我去看'],
      'resolved': {'at': at(30), 'answer': '', 'by': 'elsewhere', 'how': 'timeout'}, 'alert': '没人批，超时自动拒了，这个操作没做：要删除整个目录：~/rb-base'}),
    {'id': 'q', 'type': 'lead', 'at': at(29), 'taskId': 'tLogin', 'text': '让它接着改了。', 'quiet': true, 'threadRole': 'activity'},
    card('look', 28, {'resolved': {'at': at(27), 'answer': '我去看', 'by': 'user'}}),
    card('d', 20, {'kind': 'decide', 'taskId': 'tLogin', 'conversationId': '', 'conversation': '登录页改版', 'title': '第一阶段提交在本地，要不要推', 'asked': '两件事要你定', 'options': <String>[],
      'questions': [{'question': '本地提交要推到 main 吗？', 'options': [{'label': '推送到 main（建议）'}, {'label': '先不推'}]}, {'question': '第二阶段现在继续吗？', 'options': [{'label': '先停'}, {'label': '继续改第二阶段'}]}],
      'resolved': {'at': at(10), 'answer': '本地提交要推到 main 吗？：推送到 main（建议）\n第二阶段现在继续吗？：继续改第二阶段', 'by': 'user'}}),
    {'id': 'm', 'type': 'remember', 'at': at(9), 'target': 'memory', 'project': 'reminis-app', 'text': '像「第二阶段现在继续吗？」这类事，照「继续改第二阶段」来', 'why': '', 'done': 'saved', 'threadRole': 'main'},
    {'id': 'y', 'type': 'lead', 'at': at(8), 'taskId': 'tLogin', 'text': '已把决定转给执行对话，推送后接着改第二阶段。', 'threadRole': 'update'},
  ]);
}
