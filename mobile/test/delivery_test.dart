// 统一交付 on the phone: a branch 领航 dispatched shows where it starts and where it goes, waits for 领航's check, has one merge
// decision naming the target and what lands (apart from what stays out of git), and what it sent opens from the task's archive
// once its worktree is gone. The conversation's own job card sends the merge to the task instead of offering 收下.
// With CF_DELIVERY_DUMP=<dir> (JSON the real backend wrote at each stage) and CF_DELIVERY_SHOTS=<dir>, the last test renders
// those stages at iPhone size for looking at.
import 'dart:convert';
import 'dart:io';

// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fake_backend.dart';
import 'test_app.dart';

const title = '把项目页去重做了，合到 main';
const sha = 'cb52e1579d5eca45f25694c6c9fc09bf56ecea3b';
final files = [
  for (final path in ['src/project/badge.ts', 'src/project/dedupe.ts', 'src/project/list.ts', 'src/project/merge.ts', 'test/dedupe.test.mjs', 'ui/js/projects.js', 'ui/theme.css'])
    {'path': path, 'status': 'added', 'added': 1, 'removed': 0},
];
const loose = ['scratch.sh', 'shots/project-page.png', 'verify.log'];

Map<String, dynamic> delivery(String stage, String label, {bool merged = false, String note = ''}) => {
  'branch': 'cf/dedupe-48ac', 'start': 'main', 'base': 'eb9dfa1b85a1', 'checkout': 'research', 'target': 'main', 'from': 'user', 'fromLabel': '你指定的',
  'stage': stage, 'stageLabel': label, 'note': note,
  'landing': {'count': 7, 'added': 7, 'removed': 0, 'files': files}, 'loose': loose, 'pending': <String>[],
  if (merged) 'merged': {'target': 'main', 'head': sha, 'commit': 'bc9db54d6975c15d13aa5abb0e8f76b1b8559ae4', 'at': '2026-12-15T07:10:48Z'},
};

Map<String, dynamic> task(Map<String, dynamic> d, {bool archived = false, String phase = 'ask', String worker = 'c1'}) => {
  'id': 't1', 'title': title, 'channel': 'project:web', 'status': 'wait', 'phase': phase, 'label': phase == 'accept' ? '待验收' : '等你决定', 'state': 'active',
  'guide': phase == 'accept' ? '成果在下面。看过没问题就确认完成；哪里不对，在最下面直接说。' : '有一步等你定。', 'updated': '2026-12-15T07:10:00Z', 'conversations': [worker],
  'workers': [{'id': worker, 'name': '项目页去重', 'project': 'web', 'account': 'codex-a', 'state': 'review',
    'part': {'steps': <String>[], 'environment': {'branch': 'cf/dedupe-48ac', 'target': 'main'}}, 'delivery': d}],
  'deliverables': [
    for (final name in ['project-page.png', 'verify.log'])
      {'name': name, 'path': '.coderfleet-work/48aca227/${name == 'verify.log' ? name : 'shots/$name'}', 'source': 'conversation', 'by': '项目页去重', 'turn': 'turn1', 'project': 'web',
        if (archived) ...{'archive': '4bd973a3b8ea/48aca227/${name == 'verify.log' ? name : 'shots/$name'}', 'branch': 'cf/dedupe-48ac', 'version': sha.substring(0, 12)}},
  ],
  'history': <Map<String, dynamic>>[],
};

FakeBackend backendWith(Map<String, dynamic> t) {
  final b = FakeBackend()..seedLead();
  b.lead!['board'] = {'channels': [{'id': 'project:web', 'name': 'web', 'automatic': true, 'projects': ['web']}], 'accounts': {'web': ['codex-a']}, 'tasks': [t], 'brief': <String>[]};
  return b;
}

Future<void> openTask(WidgetTester tester, FakeBackend b) async {
  tester.view.physicalSize = const Size(390, 844);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  await pumpApp(tester, b);
  await workspacePage(tester, '任务');
  await tester.tap(find.text(title).first);
  await settle(tester);
}

Future<void> reveal(WidgetTester tester, Finder what) async {
  await tester.ensureVisible(what);
  await settle(tester, 2);
}

void main() {
  testWidgets('本地分支展示实际交付提交，人工确认独立于自动化检查', (tester) async {
    final b = backendWith({
      ...task({...delivery('closed','已交付，保留分支'), 'head':sha},phase:'accept'),
      'resultOnly':true, 'criteria':[{'id':'A1','title':'交用户验收','status':'manual'}],
    });
    await openTask(tester,b);
    await tester.tap(find.text('交付与验收'));
    await settle(tester);
    expect(find.text('仅交付分支，不合并 · cb52e15'),findsOneWidget);
    expect(find.textContaining('分支改动 7 个文件',findRichText:true),findsOneWidget);
    await tester.tap(find.textContaining('验收清单'));
    await settle(tester);
    expect(find.textContaining('待你确认'),findsOneWidget);
    expect(find.text('本轮延期'),findsNothing);
    await teardown(tester);
  });

  testWidgets('项目经验和公开 PR 巡查在任务里可查', (tester) async {
    final b=backendWith({
      ...task(delivery('reviewing','复审中')),
      'project':'web','watch':{'mode':'read','signals':['CI 失败']},
    });
    b.lead!['board']['lessons']=[{'project':'web','source':'t1','text':'切换竖屏时检查遮罩'}];
    await openTask(tester,b);
    await tester.tap(find.text('管理'));
    await settle(tester);
    final tile=find.text('项目经验 · 1');
    await reveal(tester,tile);
    await tester.tap(tile);
    await settle(tester);
    expect(find.text('切换竖屏时检查遮罩'),findsOneWidget);
    expect(find.text('CI 失败'),findsOneWidget);
    await teardown(tester);
  });

  testWidgets('任务同时展示执行进度、待决定事项、交付要求和追加决定', (tester) async {
    await openTask(tester, backendWith({
      ...task(delivery('reviewing', '复审中')),
      'status': 'run', 'label': '复审中 · 待决定', 'activity': '复审中',
      'deliveryStatus': '进行中', 'needsDecision': true, 'outcome': '交付去重后的项目页',
      'decisions': [{'text': '另需支持竖屏'}],
      'criteria':[{'id':'A1','title':'核验竖屏','status':'pending'}],
    }));
    expect(find.text('进行中 · 复审中 · 有待决定事项'), findsOneWidget);
    expect(find.text('交付要求 · 交付去重后的项目页'), findsOneWidget);
    await tester.tap(find.text('交付与验收'));
    await settle(tester);
    expect(find.text('验收清单 · 已通过 0 / 1'),findsOneWidget);
    await tester.tap(find.text('后续要求与决定（1）'));
    await settle(tester);
    expect(find.text('另需支持竖屏'), findsOneWidget);
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });

  testWidgets('交付 on the task page: start → target, the checkout left alone, waiting for 领航\'s check, what lands apart from what does not', (tester) async {
    await openTask(tester, backendWith(task(delivery('reviewing', '复审中', note: '等这件任务的整体核对，通过后才出合并决定'))));
    await tester.tap(find.text('交付与验收'));
    await settle(tester);
    expect(find.text('交付'), findsOneWidget);
    expect(find.byKey(const ValueKey('delivery:c1')), findsOneWidget);
    expect(find.text('main@eb9dfa1'), findsOneWidget);
    expect(find.textContaining('项目检出的是 research，不动它'), findsOneWidget);
    expect(find.textContaining('复审中', findRichText: true), findsOneWidget);
    // A branch carries no review of its own (the review is the task's).
    expect(find.textContaining('复审 通过'), findsNothing);
    expect(find.textContaining('入库 7 个文件', findRichText: true), findsOneWidget);
    expect(find.textContaining('不入库 3 个', findRichText: true), findsOneWidget);
    // Before the merge nothing says it merged.
    expect(find.byKey(const ValueKey('merged:c1')), findsNothing);
    await teardown(tester);
  });

  testWidgets('复审 is a step of the task on its branch: each review with its verdict and version, and its own conversation to open', (tester) async {
    final b = FakeBackend()..seedLead();
    final reviewer = b.conversation('web', '复审：项目页去重');
    b.lead!['board'] = backendWith(task({...delivery('review-failed', '复审要改，交回执行对话', note: '复审要改就不出合并决定'), 'reviews': [
      {'conversation': reviewer['id'], 'account': 'claude-b', 'state': 'changes', 'label': '复审要改', 'version': sha.substring(0, 12), 'tests': 'npm test 1 failed', 'reasons': '结论：要改', 'by': 'rule', 'at': '2026-12-15T07:00:00Z'},
    ]})).lead!['board'];
    await openTask(tester, b);
    await tester.tap(find.text('交付与验收'));
    await settle(tester);
    final row = find.byKey(ValueKey('review:${reviewer['id']}'));
    await reveal(tester, row);
    expect(find.textContaining('复审要改，交回执行对话', findRichText: true), findsOneWidget);
    expect(find.textContaining('复审 复审要改 · 版本 cb52e15 · claude-b · 测试：npm test 1 failed', findRichText: true), findsOneWidget);
    await tester.tap(row);
    await settle(tester);
    expect(find.text('复审：项目页去重'), findsWidgets);
    await teardown(tester);
  });

  testWidgets('merged: the real result (target, commit, where the target is now); what the branch sent opens from the archive', (tester) async {
    final b = backendWith(task(delivery('merged', '已合入 main', merged: true), archived: true, phase: 'accept'));
    b.archivedFiles['4bd973a3b8ea/48aca227/verify.log'] = utf8.encode('npm test\n7 passed\n');
    await openTask(tester, b);
    await tester.tap(find.text('交付与验收'));
    await settle(tester);
    expect(find.byKey(const ValueKey('merged:c1')), findsOneWidget);
    expect(find.text('已合入 main：提交 cb52e15，main 现在在 bc9db54'), findsOneWidget);
    // The stage is not said a second time next to the real result.
    expect(find.textContaining('已合入 main', findRichText: true), findsOneWidget);
    expect(find.textContaining('已入库 7 个文件', findRichText: true), findsOneWidget);
    expect(find.textContaining('已归档 · cb52e1579d5e'), findsNWidgets(2));
    final log = find.text('verify.log');
    await reveal(tester, log);
    await tester.tap(log);
    await settle(tester);
    expect(find.textContaining('7 passed'), findsOneWidget);
    expect(b.queries.any((q) => q.path.endsWith('/lead/archive') && q.queryParameters['path'] == '4bd973a3b8ea/48aca227/verify.log' && q.queryParameters.containsKey('preview')), isTrue);
    expect(b.queries.any((q) => q.path.endsWith('/turns/turn1/files')), isFalse);
    await teardown(tester);
  });

  testWidgets('the one merge decision names the target, the candidate and what lands; 收下并合并 answers exactly that card', (tester) async {
    final b = FakeBackend()..seedLead();
    final c = b.conversation('web', '项目页去重');
    b.lead!['board'] = backendWith(task(delivery('decide', '等你决定合到 main'), worker: c['id'] as String)).lead!['board'];
    b.leadItems.add({
      'id': 'd1', 'type': 'ask', 'kind': 'job', 'conversationId': c['id'], 'conversation': c['name'], 'projectId': 'web', 'turnId': 'turn1', 'at': '2026-12-15T07:10:00Z',
      'asked': '「项目页去重」合到 main？入库 7 个文件，+7 −0；3 个文件不入库（scratch.sh、shots/project-page.png、verify.log）', 'why': '合并需要你确认', 'lean': '',
      'options': ['收下并合并', '我去看'], 'free': true, 'review': '结论：通过\n测试：npm test 12 passed',
      'delivery': {'binding': {'target': 'main', 'head': sha, 'key': 'k1'}, 'branch': 'cf/dedupe-48ac', 'start': 'main', 'base': 'eb9dfa1b85a17e6c', 'from': 'user',
        'landing': {'files': files, 'added': 7, 'removed': 0}, 'loose': loose, 'review': '独立复审通过', 'only': false},
    });
    // A job card that offers no merge (领航 holds it until its check) does not say 要你定合并.
    b.leadItems.add({'id': 'u1', 'type': 'ask', 'kind': 'job', 'conversationId': c['id'], 'conversation': c['name'], 'projectId': 'web', 'turnId': 'turn0', 'at': '2026-12-15T07:09:00Z',
      'asked': '「项目页去重」核对还有没确认的部分，补齐后才出合并决定', 'why': '未确认：界面没人看过截图', 'lean': '', 'options': ['我去看'], 'free': true, 'resolved': {'answer': '我去看', 'by': 'user', 'at': '2026-12-15T07:09:30Z'}});
    await openTask(tester, b);
    // The task's one way in: 处理决定 opens its card.
    await tester.tap(find.widgetWithText(FilledButton, '处理决定'));
    await settle(tester);
    final other = find.byWidgetPredicate((w) => w.key is ValueKey<String> && (w.key! as ValueKey<String>).value.startsWith('other:'));
    if (other.evaluate().isNotEmpty) { await tester.tap(other.first); await settle(tester); }
    await reveal(tester, find.byKey(const ValueKey('deliveryBlock')));
    expect(find.byKey(const ValueKey('deliveryBlock')), findsOneWidget);
    expect(find.textContaining('合并到 main', findRichText: true), findsWidgets);
    expect(find.text('分支 cf/dedupe-48ac 从 main@eb9dfa1 起'), findsOneWidget);
    expect(find.text('候选版本 cb52e15 · 独立复审通过'), findsOneWidget);
    expect(find.textContaining('入库 7 个文件', findRichText: true), findsWidgets);
    expect(find.text('ui/theme.css  +1 −0'), findsOneWidget);
    expect(find.textContaining('不入库（留在工作目录，发出的已归档）：scratch.sh、shots/project-page.png、verify.log'), findsOneWidget);
    expect(find.textContaining('有变化这张卡作废'), findsOneWidget);
    final accept = find.widgetWithText(FilledButton, '收下并合并').first;
    await reveal(tester, accept);
    await tester.tap(accept);
    await settle(tester);
    expect(b.requests.where((r) => r['method'] == 'POST' && r['path'] == 'lead/asks/d1').single['body']['answer'], '收下并合并');
    await teardown(tester);
  });

  testWidgets('a 统一交付 card\'s line drops the job\'s 「title」 as the desktop does (JOB_SAID); other words stay whole', (tester) async {
    final b = FakeBackend()..seedLead();
    final c = b.conversation('web', '项目页去重');
    Map<String, dynamic> card(String id, String asked, List<String> options) => {'id': id, 'type': 'ask', 'kind': 'job', 'conversationId': c['id'], 'conversation': c['name'],
      'projectId': 'web', 'turnId': 't-$id', 'at': '2026-12-15T07:10:00Z', 'asked': asked, 'why': '', 'lean': '', 'options': options, 'free': true};
    b.leadItems
      ..add(card('k1', '「把项目页的列表去重」核对还有没确认的部分，补齐后才出合并决定', ['我去看']))
      ..add(card('k2', '「把项目页的列表去重」合到 main？入库 7 个文件，+7 −0；3 个文件不入库（scratch.sh、shots/project-page.png、verify.log）', ['收下并合并', '我去看']));
    tester.view.physicalSize = const Size(1170, 2532);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
    await pumpApp(tester, b);
    await tester.tap(find.byTooltip('领航'));
    await settle(tester);
    await tester.tap(find.byKey(const ValueKey('leadWait')));
    await settle(tester);
    // The sheet's lines: what happened, not the job's title again (the line names the conversation already).
    Finder line(bool Function(String) test) => find.byWidgetPredicate((w) => w is RichText && test(w.text.toPlainText()));
    expect(line((t) => t.startsWith('合到 main？入库 7 个文件')), findsWidgets);
    expect(line((t) => t.startsWith('核对还有没确认的部分')), findsWidgets);
    expect(line((t) => t.startsWith('「把项目页的列表去重」')), findsNothing);
    final rows = Platform.environment['CF_DELIVERY_SHOTS'] ?? '';
    if (rows.isNotEmpty) {
      // Position the actual row independently of the sheet's heading and opening height.
      await reveal(tester, line((t) => t.startsWith('核对还有没确认的部分')).first);
      await screenshot(tester, '$rows/phone-08-waiting-rows-titles.png');
    }
    // A card that offers no merge says to look, not 要你定合并.
    expect(find.text('要你看一眼'), findsWidgets);
    await teardown(tester);
  });

  final dump = Platform.environment['CF_DELIVERY_DUMP'] ?? '', shots = Platform.environment['CF_DELIVERY_SHOTS'] ?? '';
  testWidgets('the real backend\'s stages at iPhone size (CF_DELIVERY_DUMP → CF_DELIVERY_SHOTS)', skip: dump.isEmpty || shots.isEmpty, (tester) async {
    Map<String, dynamic> read(String name) => jsonDecode(File('$dump/$name').readAsStringSync()) as Map<String, dynamic>;
    final png = File('$dump/archive-project-page.png').readAsBytesSync(), log = File('$dump/archive-verify.log').readAsBytesSync();
    Future<FakeBackend> stage(String name) async {
      final view = read('$name.lead.json');
      final b = FakeBackend()..seedLead();
      b.leadItems..clear()..addAll([for (final item in view['items'] as List) item as Map<String, dynamic>]);
      b.lead!['board'] = view['board'];
      b.lead!['waitingList'] = view['waitingList'];
      final t = (view['board']['tasks'] as List).first as Map<String, dynamic>;
      final w = (t['workers'] as List).first as Map<String, dynamic>;
      // The executor's conversation, under the id the real backend gave it.
      final c = b.conversation('web', w['name'] as String)..['id'] = w['id'];
      final job = read('$name.job.json');
      c['job'] = (job['job'] as Map)['state'];
      b.turns[w['id'] as String] = [];
      b.jobs[w['id'] as String] = job['job'] as Map<String, dynamic>;
      for (final f in t['deliverables'] as List) {
        final file = f as Map<String, dynamic>;
        final bytes = file['name'] == 'verify.log' ? log : png;
        b.sentFiles[file['path'] as String] = bytes;
        if (file['archive'] is String) b.archivedFiles[file['archive'] as String] = bytes;
      }
      return b;
    }
    tester.view.physicalSize = const Size(1170, 2532);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
    String stageTitle(FakeBackend b) => (b.lead!['board']['tasks'] as List).first['title'] as String;
    Future<void> taskPage(FakeBackend b, String shot, {bool scroll = true}) async {
      await pumpApp(tester, b);
      await workspacePage(tester, '任务');
      await tester.tap(find.text(stageTitle(b)).first);
      await settle(tester);
      await screenshot(tester, '$shots/$shot-top.png');
      await tester.tap(find.text('交付与验收'));
      await settle(tester);
      if (scroll) {
        if (find.text('成果').evaluate().isNotEmpty) await reveal(tester, find.text('成果').first);
        await screenshot(tester, '$shots/$shot.png');
      }
    }
    // Before the first decision, a branch has only just been dispatched.
    var b = await stage('03-checking');
    await taskPage(b, 'phone-03-task-checking');
    await teardown(tester);
    // The one merge decision (7 files land, 3 do not).
    b = await stage('04-decide');
    await pumpApp(tester, b);
    await workspacePage(tester, '任务');
    await tester.tap(find.text(stageTitle(b)).first);
    await settle(tester);
    final decision = find.widgetWithText(ListTile, (b.lead!['board']['tasks'] as List).first['inbox'].first['title'] as String);
    await reveal(tester, decision);
    await tester.tap(decision);
    await settle(tester);
    final other = find.byWidgetPredicate((w) => w.key is ValueKey<String> && (w.key! as ValueKey<String>).value.startsWith('other:'));
    if (other.evaluate().isNotEmpty) { await tester.tap(other.first); await settle(tester); }
    await screenshot(tester, '$shots/phone-04-merge-decision.png');
    await reveal(tester, find.byKey(const ValueKey('deliveryBlock')));
    await screenshot(tester, '$shots/phone-04-merge-decision-block.png');
    await teardown(tester);
    // Before the merge: the task's files open from the conversation's turn (the worktree is there).
    b = await stage('04-decide');
    await taskPage(b, 'phone-05-task-decide-before-archive');
    await teardown(tester);
    // Merged: the real result; after the worktree is gone what it sent opens from the archive.
    b = await stage('06-merged');
    await taskPage(b, 'phone-06-task-merged-after-archive');
    await tester.tap(find.text('project-page.png').first);
    await settle(tester, 12);
    await screenshot(tester, '$shots/phone-07-archived-screenshot-opened.png');
    expect(b.queries.any((q) => q.path.endsWith('/lead/archive')), isTrue);
    await teardown(tester);
  });
}
