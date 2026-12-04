// 任务: parsing, the three statuses, the list's groups, the home button without a count, creating, ticking, dispatching, and a refresh that keeps what is typed.
import 'package:coderfleet_mobile/src/models.dart';
import 'package:coderfleet_mobile/src/taskboard.dart';
import 'package:coderfleet_mobile/src/ui/chat_screen.dart';
import 'package:coderfleet_mobile/src/ui/tasks_screen.dart';
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fake_backend.dart';
import 'test_app.dart';
import 'package:coderfleet_mobile/src/clock.dart';

List<Map<String, dynamic>> calls(FakeBackend backend, String method, String path) =>
    backend.requests.where((item) => item['method'] == method && item['path'] == path).toList();

/// The app with the prototype's board, on the task list; a tall screen so a whole task is laid out.
Future<FakeBackend> openTasks(WidgetTester tester) async {
  tester.view.physicalSize = const Size(1000, 3200);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  final backend = FakeBackend()..seedTasks();
  await pumpApp(tester, backend);
  await tester.tap(find.byTooltip('任务'));
  await settle(tester);
  return backend;
}

final briefField = find.byKey(const ValueKey('dispatch-brief'));
final searchField = find.byKey(const ValueKey('sheet-search'));
final filterPill = find.byKey(const ValueKey('task-filter'));

/// Opens the list's filter sheet and picks [label].
Future<void> pickFilter(WidgetTester tester, String label) async {
  await tester.tap(filterPill);
  await settle(tester, 2);
  await tester.tap(find.descendant(of: find.byKey(const ValueKey('project-sheet')), matching: find.text(label)));
  await settle(tester, 2);
}

/// Labels of a sheet's rows, in order.
List<String> rowLabels(WidgetTester tester, Finder list) => [
      for (final row in tester.widgetList<Text>(find.descendant(of: list, matching: find.byType(Text))))
        if (row.data != null && int.tryParse(row.data!) == null) row.data!,
    ];

Future<Map<String, dynamic>> openTask(WidgetTester tester, FakeBackend backend, String title) async {
  await tester.tap(find.text(title));
  await settle(tester, 4);
  return backend.tasks!.firstWhere((item) => item['title'] == title);
}

void main() {
  test('a task and the board parse from the backend', () {
    final board = TaskBoard.fromJson({
      'tasks': [
        {'id': 'aaaaaaaaaaaa', 'title': '修时间', 'project': 'coderfleet', 'status': 'doing', 'goal': 'g', 'standard': '- [x] a\n- [ ] b', 'checked': {'done': 1, 'all': 2},
          'dispatches': [
            {'id': 'd1', 'target': {'kind': 'account', 'project': 'coderfleet', 'account': 'codex-2'}, 'name': 'codex-2', 'brief': 'b', 'state': 'returned', 'at': '2026-11-30T08:00:00Z',
              'back': '2026-11-30T09:00:00Z', 'result': '好了'},
            {'id': 'd2', 'target': {'kind': 'lead'}, 'name': '领航', 'brief': 'c', 'state': 'running', 'at': '2026-11-30T10:00:00Z'},
          ],
          'progress': [{'at': '2026-11-30T09:00:00Z', 'by': 'codex-2', 'text': '**做完了**\n细节'}], 'source': 'lead',
          'createdAt': '2026-11-30T07:00:00Z', 'updatedAt': '2026-11-30T10:00:00Z', 'log': [{'at': '2026-11-30T07:00:00Z', 'by': '领航', 'what': '建了任务'}]},
        {'id': 'bbbbbbbbbbbb', 'title': 'x', 'status': 'nonsense'},
      ],
      'targets': {'lead': true, 'projects': [{'id': 'coderfleet', 'accounts': ['claude-1', 'codex-2']}], 'conversations': [{'id': 'c1', 'name': '补测试', 'projectId': 'coderfleet'}]},
      'projects': [{'id': 'coderfleet', 'tasks': 1}, {'id': 'agy-lab', 'tasks': 0}], 'noProject': 1,
    });
    final task = board.tasks.first;
    expect((task.status, task.done, task.all, task.fromLead, task.project), (TaskStatus.doing, 1, 2, true, 'coderfleet'));
    expect(task.dispatches.first.target, const AccountTarget('coderfleet', 'codex-2'));
    expect(task.dispatches.first.state, DispatchState.returned);
    expect(task.dispatches.first.back, DateTime.utc(2026, 11, 30, 9));
    expect(task.running?.name, '领航');
    // 轮到谁 comes from the backend; one that does not say it leaves both empty.
    expect((task.turn, task.turnWho, task.dispatches.last.says), ('', '', ''));
    final told = Task.fromJson({'id': 't9', 'title': 't', 'status': 'doing', 'turn': {'who': 'you', 'says': '自查通过，等你收下', 'label': '等你'}, 'dispatches': [
      {'id': 'd9', 'target': {'kind': 'account', 'project': 'p', 'account': 'a'}, 'name': 'a', 'brief': 'b', 'state': 'running', 'at': '2026-11-30T08:00:00Z', 'branch': true,
        'job': {'state': 'review', 'review': 'pass'}, 'stand': {'who': 'you', 'says': '自查通过，等你收下'}, 'playbook': {'id': 'bug', 'name': '修 bug'}},
      {'id': 'd8', 'target': {'kind': 'account', 'project': 'p', 'account': 'a'}, 'name': 'a', 'brief': 'b', 'state': 'running', 'at': '2026-11-30T08:00:00Z', 'branch': true, 'job': {'state': 'review', 'review': 'pass'}},
    ]});
    expect((told.turn, told.turnWho), ('等你', 'you'));
    // 领航's block for a task it sent out: the task (its id opens it), the kind of account and the 打法; one without `sent` has none.
    LeadItem did(Object? sent) => LeadItem.fromJson({'id': 'd1', 'type': 'did', 'action': 'start', 'sent': sent});
    final sent = did({'taskId': 't9', 'task': '分析领航', 'type': 'codex', 'playbook': '只查不改'}).sent!;
    expect([sent.taskId, sent.task, ...sent.tags], ['t9', '分析领航', 'codex', '只查不改']);
    expect(did({'taskId': 't9', 'task': '分析领航', 'type': 'claude', 'playbook': ''}).sent!.tags, ['claude']);
    expect(did(null).sent, isNull);
    expect((told.dispatches[0].standing, told.dispatches[0].playbook), ('自查通过，等你收下', '修 bug'));
    expect(told.dispatches[1].standing, '复审通过，等你收下', reason: 'an older backend: the job\'s own words');
    expect(firstLine(task.lastReport!.text), '做完了');
    expect(task.log.single.text, '建了任务');
    // Something unknown is read leniently.
    expect((board.tasks.last.status, board.tasks.last.all, board.tasks.last.dispatches.length), (TaskStatus.todo, 0, 0));
    expect(board.count(TaskStatus.doing), 1);
    expect(board.targets.forTask('').map((item) => item.label), ['让领航安排', 'coderfleet · claude-1', 'coderfleet · codex-2', '会话：补测试']);
    expect(board.targets.forTask('').last.target.toJson(), {'kind': 'conversation', 'conversationId': 'c1'});
    // The filter's list as the backend counted and ordered it.
    expect(board.projects, [(id: 'coderfleet', tasks: 1), (id: 'agy-lab', tasks: 0)]);
    expect(board.noProject, 1);
    expect(board.tasks.first.createdAt, DateTime.utc(2026, 11, 30, 7));
    expect((task.dispatches.first.branch, task.dispatches.first.branchNote, task.dispatches.first.job), (false, '', null));
    expect(task.fromSchedule, false);
    expect([for (final item in board.targets.forTask('')) item.target.branchable], [false, true, true, true]);
  });

  test('three statuses: 待开始, 进行中, 结束; older names read as the backend reads them', () {
    expect(TaskStatus.values.map((item) => item.label), ['待开始', '进行中', '结束']);
    TaskStatus parse(String value) => Task.fromJson({'id': 'x', 'title': 'x', 'status': value}).status;
    expect([for (final value in ['todo', 'doing', 'done', 'decide', 'stuck', 'dropped', 'nonsense', '']) parse(value)],
        [TaskStatus.todo, TaskStatus.doing, TaskStatus.done, TaskStatus.doing, TaskStatus.doing, TaskStatus.done, TaskStatus.todo, TaskStatus.todo]);
    expect([for (final status in TaskStatus.values) status.closed], [false, false, true]);
  });

  test('branch work handed back while its branch is open: still running, its result kept, waiting for 收下 or 丢弃', () {
    final base = {'id': 'd1', 'target': {'kind': 'account', 'project': 'p', 'account': 'a'}, 'name': 'a', 'brief': 'b', 'state': 'running', 'at': '2026-11-30T08:00:00Z', 'branch': true};
    final handed = TaskDispatch.fromJson({...base, 'result': '做好了', 'handedBack': '2026-11-30T09:00:00Z'});
    expect((handed.running, handed.result, handed.handedBack, handed.waitingToSettle), (true, '做好了', DateTime.utc(2026, 11, 30, 9), true));
    expect((TaskDispatch.fromJson(base).handedBack, TaskDispatch.fromJson(base).waitingToSettle), (null, false));
    // Once it ended, it no longer waits.
    expect(TaskDispatch.fromJson({...base, 'state': 'returned', 'handedBack': '2026-11-30T09:00:00Z', 'back': '2026-11-30T10:00:00Z'}).waitingToSettle, false);
  });

  test('「建于」 on a list card: today the time, this year month and day, earlier the year too', () {
    final now = DateTime(2026, 12, 1, 15, 30);
    expect(createdLabel(DateTime(2026, 12, 1, 9, 5), now: now), '建于 09:05');
    expect(createdLabel(DateTime(2026, 11, 30, 23, 59), now: now), '建于 11月30日');
    expect(createdLabel(DateTime(2025, 6, 1, 10), now: now), '建于 2025年6月1日');
  });

  for (final width in [320.0, 390.0]) {
    testWidgets('the list shows 「建于」 from createdAt, not when it last changed; a long title gives way at $width wide', (tester) async {
      tester.view.physicalSize = Size(width, 844);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      final now = currentTime();
      final backend = FakeBackend();
      final long = backend.addTask('这是一个特别特别长的任务主题，用来看列表里的建于时间和进度会不会被挤掉或者换行' * 2, status: 'doing', at: now.subtract(const Duration(minutes: 1)));
      final earlier = backend.addTask('去年建的', status: 'doing', at: DateTime(now.year - 1, 6, 1, 10));
      // Changed just now: the card must still say when it was created.
      for (final item in [long, earlier]) {
        item['updatedAt'] = now.toUtc().toIso8601String();
      }
      await pumpApp(tester, backend);
      await tester.tap(find.byTooltip('任务'));
      await settle(tester);
      String two(int value) => value.toString().padLeft(2, '0');
      final created = DateTime.parse(long['createdAt'] as String).toLocal();
      final today = find.text('建于 ${two(created.hour)}:${two(created.minute)}');
      expect(today, findsOneWidget);
      expect(find.text('建于 ${now.year - 1}年6月1日'), findsOneWidget);
      // The time and the count stay whole on the title's line, inside the card; the title is the one cut short.
      final title = find.textContaining('这是一个特别特别长');
      final count = find.descendant(of: find.ancestor(of: today, matching: find.byType(Row)).first, matching: find.text('0/2'));
      expect(count, findsOneWidget);
      expect(tester.getTopRight(title).dx, lessThanOrEqualTo(tester.getTopLeft(today).dx));
      expect(tester.getTopRight(today).dx, lessThanOrEqualTo(tester.getTopLeft(count).dx));
      expect(tester.getTopRight(count).dx, lessThanOrEqualTo(width));
      expect((tester.getSize(today).height - tester.getSize(count).height).abs(), lessThan(2));
      expect(tester.renderObject<RenderParagraph>(find.descendant(of: title, matching: find.byType(RichText))).didExceedMaxLines, isTrue);
      expect(tester.takeException(), isNull);
      await teardown(tester);
    });
  }

  testWidgets('a long title shows whole in the detail at 320 wide: it wraps, the status goes under it, nothing overflows', (tester) async {
    tester.view.physicalSize = const Size(320, 844);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final backend = FakeBackend();
    const long = '写周报模板，顺便把每周要汇报的几件事整理成固定的几段，标题写长一点看详情里能不能完整显示';
    backend.addTask(long, status: 'doing');
    await pumpApp(tester, backend);
    await tester.tap(find.byTooltip('任务'));
    await settle(tester);
    await tester.tap(find.textContaining('写周报模板'));
    await settle(tester, 4);
    // The list card cuts it short; the detail shows all of it, over several lines.
    final title = find.text(long);
    expect(title, findsOneWidget);
    final paragraph = tester.renderObject<RenderParagraph>(find.descendant(of: title, matching: find.byType(RichText)));
    expect(paragraph.didExceedMaxLines, isFalse);
    expect(tester.getSize(title).height, greaterThan(22 * 1.3 * 1.5));
    // The status sits under the title, inside the screen.
    final status = find.text('进行中').last;
    expect(tester.getTopLeft(status).dy, greaterThanOrEqualTo(tester.getBottomLeft(title).dy));
    expect(tester.getTopRight(title).dx, lessThanOrEqualTo(320));
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });

  testWidgets('进展 and 记录 at 320 wide: when · who above the text, a 53-character name cut and shown whole on long-press; a brief that repeats the goal is one line, a long one folds to three', (tester) async {
    tester.view.physicalSize = const Size(320, 3000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final backend = FakeBackend();
    const name = 'claude-max-backup-account-zhchxiao123456-proton-me-02';
    final now = currentTime();
    String ago(int minutes) => now.subtract(Duration(minutes: minutes)).toUtc().toIso8601String();
    const goal = '只读排查公开 Issues，按作者筛选，逐条给出编号、链接、状态和修法。';
    final long = List.filled(8, '先改桌面再改手机，改完在五档宽度下截图，贴到交回结果里，不要改别的页面。').join('\n');
    final task = backend.addTask('长账号', goal: goal, standard: '', dispatches: [
      {'id': 'd1', 'target': {'kind': 'account', 'project': 'p', 'account': name}, 'name': name, 'brief': '**长账号**\n\n$goal', 'briefIsGoal': true, 'state': 'running', 'at': ago(30)},
      {'id': 'd2', 'target': {'kind': 'lead'}, 'name': '领航', 'brief': long, 'state': 'running', 'at': ago(20)},
    ], progress: [{'at': ago(10), 'by': name, 'text': '开始：查 **Issue**'}]);
    (task['log'] as List).add({'at': ago(5), 'by': name, 'what': '汇报进展：开始：查 Issue'});
    await pumpApp(tester, backend);
    await tester.tap(find.byTooltip('任务'));
    await settle(tester);
    await tester.tap(find.text('长账号'));
    await settle(tester, 4);

    // The name: one line, cut, inside the screen, whole on long-press; the text under it gets the full width.
    final heads = find.byWidgetPredicate((widget) => widget is Tooltip && widget.message == name);
    expect(heads, findsNWidgets(2), reason: 'one in 进展, one in 记录');
    for (final head in heads.evaluate()) {
      final text = find.descendant(of: find.byWidget(head.widget), matching: find.text(name));
      final paragraph = tester.renderObject<RenderParagraph>(find.descendant(of: text, matching: find.byType(RichText)));
      expect(paragraph.didExceedMaxLines, isTrue);
      expect(tester.getTopRight(text).dx, lessThanOrEqualTo(320));
    }
    final report = find.text('开始：查 Issue', findRichText: true).first;
    final when = find.byWidget(heads.evaluate().first.widget);
    final row = find.ancestor(of: when, matching: find.byType(Row)).first;
    expect(tester.getTopLeft(report).dx, closeTo(tester.getTopLeft(row).dx, 1), reason: 'the text starts where the line above starts, not after the name');
    expect(tester.getTopLeft(report).dy, greaterThanOrEqualTo(tester.getBottomLeft(row).dy - 1));
    await tester.longPress(find.byWidget(heads.evaluate().first.widget));
    await tester.pump(const Duration(milliseconds: 300));
    expect(find.text(name), findsWidgets);
    await settle(tester, 2);

    // In 派发 the state sits at the right edge and the name takes the rest of the line.
    for (final state in find.text('在做').evaluate()) { expect(tester.getTopRight(find.byWidget(state.widget)).dx, greaterThan(270)); }
    final header = find.textContaining(name, findRichText: true).first;
    expect(tester.getSize(header).width, greaterThan(150));

    // The brief that only repeats the goal: one line, 看原文 shows it.
    expect(find.text('交代同目标'), findsOneWidget);
    expect(find.textContaining('长账号', findRichText: true), findsWidgets);
    await tester.tap(find.text('看原文'));
    await settle(tester, 2);
    expect(find.text('收起'), findsOneWidget);
    // The long one: three lines, then all of it.
    final folded = find.text(long);
    expect(folded, findsOneWidget);
    expect(tester.renderObject<RenderParagraph>(find.descendant(of: folded, matching: find.byType(RichText))).didExceedMaxLines, isTrue);
    await tester.tap(find.text('展开全部'));
    await settle(tester, 2);
    expect(find.text('展开全部'), findsNothing);
    expect(find.text(long), findsNothing, reason: 'open, it shows as Markdown');
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });

  test('briefIsGoal parses; a brief as plain text keeps its lines', () {
    final base = {'id': 'd1', 'target': {'kind': 'lead'}, 'name': '领航', 'brief': 'b', 'state': 'running', 'at': '2026-11-30T08:00:00Z'};
    expect(TaskDispatch.fromJson({...base, 'briefIsGoal': true}).briefIsGoal, isTrue);
    expect(TaskDispatch.fromJson(base).briefIsGoal, isFalse, reason: 'an older backend: shown as a brief of its own');
    expect(plainLines('**改**桌面\n\n- [ ] 手机\n## 测试'), '改桌面\n手机\n测试');
  });

  test('a branch dispatch, its job and what it changed parse; the job says where it stands', () {
    final dispatch = TaskDispatch.fromJson({'id': 'd1', 'target': {'kind': 'account', 'project': 'p', 'account': 'a'}, 'name': 'a', 'brief': 'b', 'state': 'running', 'at': '2026-11-30T08:00:00Z',
      'branch': true, 'branchNote': '项目不是 git 仓库，就在项目目录里做了',
      'job': {'state': 'review', 'phase': '', 'review': 'pass', 'reason': '', 'accepting': false, 'branch': 'cf/x'}});
    expect((dispatch.branch, dispatch.branchNote, dispatch.job!.state, dispatch.job!.review, dispatch.job!.branch), (true, '项目不是 git 仓库，就在项目目录里做了', 'review', 'pass', 'cf/x'));
    DispatchJob job(String state, {String phase = '', String review = '', bool accepting = false}) => DispatchJob(state: state, phase: phase, review: review, accepting: accepting);
    expect(job('working').label, '在分支里做');
    expect(job('working', phase: 'reviewing').label, '复审中');
    expect(job('waiting').label, '停下来等你');
    expect(job('review', review: 'pass').label, '复审通过，等你收下');
    expect(job('review', review: 'changes').label, '做完了，等你看');
    expect(job('review', review: 'pass', accepting: true).label, '正在合并');
    expect(job('accepted').label, '');
    expect([for (final state in ['working', 'waiting', 'review', 'accepted', 'discarded']) (job(state).open, job(state).settleable)],
        [(true, false), (true, true), (true, true), (false, false), (false, false)]);
    expect(job('review', accepting: true).settleable, false);
    final changes = BranchChanges.fromJson({'files': [{'path': 'a.dart', 'added': 3, 'removed': 1, 'status': 'modified'}, {'path': 'b.dart', 'added': 9, 'removed': 0, 'status': 'added'}], 'added': 12, 'removed': 1});
    expect(changes.summary, '改了 2 个文件 +12 −1');
    expect(changes.files.last.status, 'added');
    final scheduled = Task.fromJson({'id': 'x', 'title': 't', 'source': 'schedule', 'scheduleId': 's1'});
    expect((scheduled.fromSchedule, scheduled.scheduleId), (true, 's1'));
  });

  test('groups follow 进行中, 待开始, 定时跑的, then 结束; newest first; filtered by project', () {
    Map<String, dynamic> task(String id, String status, String at, [String project = '', String source = '']) =>
        {'id': id, 'title': id, 'status': status, 'project': project, 'updatedAt': at, 'source': source};
    final board = TaskBoard.fromJson({'tasks': [
      task('a', 'todo', '2026-11-30T01:00:00Z'), task('b', 'dropped', '2026-11-30T02:00:00Z'), task('c', 'decide', '2026-11-30T03:00:00Z', 'p'),
      task('d', 'doing', '2026-11-30T04:00:00Z'), task('e', 'doing', '2026-11-30T05:00:00Z', 'p'), task('f', 'stuck', '2026-11-30T06:00:00Z'), task('g', 'done', '2026-11-30T07:00:00Z'),
      // 定时 runs: all in 定时跑的, whatever their status.
      task('s', 'done', '2026-11-30T08:00:00Z', 'p', 'schedule'), task('t', 'todo', '2026-11-30T09:00:00Z', '', 'schedule'),
      task('u', 'doing', '2026-11-30T10:00:00Z', '', 'schedule'), task('v', 'decide', '2026-11-30T11:00:00Z', '', 'schedule'),
    ]});
    expect(board.groups().map((group) => group.label), ['进行中', '待开始', '定时跑的', '结束']);
    expect(board.groups().map((group) => group.folded), [false, false, true, true]);
    expect(board.count(TaskStatus.doing), 6);
    expect((board.task('s')!.fromSchedule, board.task('s')!.fromLead, board.task('a')!.fromSchedule), (true, false, false));
    expect(board.groups().map((group) => group.tasks.map((item) => item.id).join()), ['fedc', 'a', 'vuts', 'gb']);
    expect(board.groups(filter: const TaskFilter.project('p')).map((group) => group.tasks.map((item) => item.id).join()), ['ec', '', 's', '']);
    expect(board.groups(filter: TaskFilter.none).map((group) => group.tasks.map((item) => item.id).join()), ['fd', 'a', 'vut', 'gb']);
    expect(const TaskFilter.project(''), TaskFilter.none);
    expect([TaskFilter.all.label, TaskFilter.none.label, const TaskFilter.project('p').label], ['全部任务', '无项目', '项目：p']);
  });

  test('dispatch targets: 领航, the task\'s own project\'s accounts, the other projects\', then conversations; a search is a case-insensitive substring', () {
    final targets = TaskTargets.fromJson({'lead': true, 'projects': [{'id': 'a', 'accounts': ['a1']}, {'id': 'b', 'accounts': ['b1', 'b2']}], 'conversations': [{'id': 'c', 'name': '补测试'}]});
    expect(targets.forTask('b').map((item) => item.label), ['让领航安排', 'b · b1', 'b · b2', 'a · a1', '会话：补测试']);
    expect(TaskTargets.fromJson({'projects': [{'id': 'a', 'accounts': ['a1']}]}).forTask('').map((item) => item.label), ['a · a1']);
    expect([matchesSearch('ByClaw-docs', ' by'), matchesSearch('hobby', 'BY'), matchesSearch('x', 'by'), matchesSearch('x', '')], [true, true, false, true]);
  });

  test('验收标准 splits into Markdown and checklist lines numbered like the backend', () {
    final parts = standardParts('说明\n\n- [x] 一\n  * [ ] 二\n- 不是\n+ [X] 三');
    expect([for (final part in parts) part.index], [-1, 0, 1, -1, 2]);
    expect([for (final part in parts) part.done], [false, true, false, false, true]);
    expect(parts[2].text, '二');
    expect(parts[3].markdown, '- 不是');
    expect(firstLine('\n## 30 分钟\nx'), '30 分钟');
  });

  testWidgets('home: the 任务 button carries no count, and home does not read the board', (tester) async {
    final backend = FakeBackend()..seedTasks();
    await pumpApp(tester, backend);
    expect(find.byTooltip('任务'), findsOneWidget);
    expect(find.descendant(of: find.byTooltip('任务'), matching: find.byType(Badge)), findsNothing);
    expect(find.descendant(of: find.byTooltip('任务'), matching: find.byType(Text)), findsNothing);
    expect(calls(backend, 'GET', 'taskboard'), isEmpty);
    await teardown(tester);
  });

  testWidgets('the list: counts, groups in order, closed ones folded, filter by project', (tester) async {
    await openTasks(tester);
    expect(find.text('7 件进行中'), findsOneWidget);
    for (final gone in ['等你决定', '卡住了', '已完成', '已放弃']) { expect(find.textContaining(gone), findsNothing); }
    double top(String text) => tester.getTopLeft(find.text(text)).dy;
    expect(top('进行中 7'), lessThan(top('待开始 1')));
    expect(top('待开始 1'), lessThan(top('结束 2')));
    // Newest-updated first within a group.
    expect(top('修复双端消息时间'), lessThan(top('设置页加代理开关')));
    expect(top('设置页加代理开关'), lessThan(top('iOS 推送证书过期')));
    // A card: progress, the latest report's first line as plain text, who it is with.
    expect(find.text('4/5'), findsOneWidget);
    expect(find.text('手机端改完了，flutter test 全过。两端都好了，等你在手机上看一眼'), findsOneWidget);
    expect(find.text('派给 领航'), findsOneWidget);
    expect(find.text('还没有进展'), findsOneWidget);

    // 结束: folded at the end.
    expect(find.text('发布流程写进 RELEASING.md'), findsNothing);
    expect(find.text('试用 Hermes 账号'), findsNothing);
    await tester.tap(find.text('结束 2'));
    await tester.pump();
    expect(find.text('发布流程写进 RELEASING.md'), findsOneWidget);
    expect(find.text('试用 Hermes 账号'), findsOneWidget);

    // 定时跑的: after 待开始, before 结束, folded; every status of a run in it, newest first, each card with its status.
    expect(top('待开始 1'), lessThan(top('定时跑的 2')));
    expect(top('定时跑的 2'), lessThan(top('结束 2')));
    expect(find.text('每日检查依赖更新 · 12月1日'), findsNothing);
    await tester.tap(find.text('定时跑的 2'));
    await tester.pump();
    expect(top('每日检查依赖更新 · 12月1日'), lessThan(top('每日检查依赖更新 · 11月30日')));
    expect(top('每日检查依赖更新 · 11月30日'), lessThan(top('结束 2')));
    expect(find.descendant(of: find.ancestor(of: find.text('每日检查依赖更新 · 12月1日'), matching: find.byType(Row)).first, matching: find.text('待开始')), findsOneWidget);
    expect(find.descendant(of: find.ancestor(of: find.text('每日检查依赖更新 · 11月30日'), matching: find.byType(Row)).first, matching: find.text('结束')), findsOneWidget);
    await tester.tap(find.text('每日检查依赖更新 · 12月1日'));
    await settle(tester, 4);
    expect(find.text('定时跑的'), findsOneWidget);
    expect(find.text('在领航里建的'), findsNothing);
    await tester.pageBack();
    await settle(tester, 4);

    await pickFilter(tester, 'reminis-app');
    expect(find.text('项目：reminis-app'), findsOneWidget);
    expect(find.text('iOS 推送证书过期'), findsOneWidget);
    expect(find.text('修复双端消息时间'), findsNothing);
    expect(find.text('进行中 1'), findsOneWidget);
    expect(find.text('待开始 1'), findsNothing, reason: 'a group with nothing in it is left out');
    await teardown(tester);

    // A board with nothing on it says how to start.
    await pumpApp(tester, FakeBackend()..tasks = []);
    await tester.tap(find.byTooltip('任务'));
    await settle(tester);
    expect(find.text('0 件进行中'), findsOneWidget);
    expect(find.text('还没有任务。在上面写个主题，回车就建好了。'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('a title and enter creates a task, clears the field and opens it', (tester) async {
    final backend = await openTasks(tester);
    await pickFilter(tester, 'coderfleet');
    await tester.enterText(find.byType(TextField), '设置页加搜索');
    await tester.testTextInput.receiveAction(TextInputAction.done);
    await settle(tester, 4);
    expect(calls(backend, 'POST', 'taskboard').single['body'], {'title': '设置页加搜索', 'project': 'coderfleet'});
    // The task's page: its title, 待开始, the default checklist.
    Finder page(String text) => find.descendant(of: find.byType(TaskScreen), matching: find.text(text));
    expect(page('主题'), findsOneWidget);
    expect(page('设置页加搜索'), findsOneWidget);
    expect(page('待开始'), findsOneWidget);
    expect(page('0/2'), findsOneWidget);
    await tester.pageBack();
    await settle(tester, 4);
    expect(find.byType(TaskScreen), findsNothing);
    expect(find.text('设置页加搜索'), findsOneWidget);
    expect(tester.widget<TextField>(find.byType(TextField)).controller!.text, '');
    await teardown(tester);
  });

  testWidgets('a task: 领航-made tag, ticking a box sends its index without opening the editor, status sheet with three, delete only when 结束', (tester) async {
    final backend = await openTasks(tester);
    final task = await openTask(tester, backend, '修复双端消息时间');
    expect(find.text('4/5'), findsOneWidget);
    expect(find.text('验收标准 4/5'), findsOneWidget);
    // When it was created and last changed, as on the desktop.
    expect(find.textContaining(RegExp(r'^建于 .+ · 更新于 .+$')), findsOneWidget);
    // Newest dispatch first; returned ones show their result.
    expect(tester.getTopLeft(find.text('codex-2  账号', findRichText: true)).dy, lessThan(tester.getTopLeft(find.text('claude-work  账号', findRichText: true)).dy));
    expect(find.text('交回了'), findsNWidgets(2));
    expect(find.text('收回'), findsNothing);

    await tester.tap(find.byIcon(Icons.radio_button_unchecked));
    await settle(tester, 3);
    expect(calls(backend, 'POST', 'taskboard/${task['id']}/check').single['body'], {'index': 4, 'done': true});
    expect(find.text('验收标准 5/5'), findsOneWidget);
    expect(find.text('保存'), findsNothing);
    // And back.
    await tester.tap(find.byIcon(Icons.check_circle).first);
    await settle(tester, 3);
    expect(calls(backend, 'POST', 'taskboard/${task['id']}/check').last['body'], {'index': 0, 'done': false});

    await tester.tap(find.descendant(of: find.byType(TaskScreen), matching: find.text('进行中')));
    await settle(tester, 2);
    final sheet = find.ancestor(of: find.text('状态'), matching: find.byType(SingleChildScrollView));
    expect([for (final pill in tester.widgetList<StatusPill>(find.descendant(of: sheet, matching: find.byType(StatusPill)))) pill.status.label], ['待开始', '进行中', '结束']);
    expect(find.text('删除任务…'), findsNothing, reason: 'only a task that ended can be deleted');
    await tester.tap(find.descendant(of: sheet, matching: find.text('待开始')));
    await settle(tester, 3);
    expect(calls(backend, 'PUT', 'taskboard/${task['id']}').single['body'], {'status': 'todo'});
    await tester.tap(find.descendant(of: find.byType(TaskScreen), matching: find.text('待开始')));
    await settle(tester, 2);
    expect(find.text('删除任务…'), findsNothing);
    await tester.tap(find.descendant(of: sheet, matching: find.text('结束')));
    await settle(tester, 3);
    expect(calls(backend, 'PUT', 'taskboard/${task['id']}').last['body'], {'status': 'done'});
    await tester.tap(find.descendant(of: find.byType(TaskScreen), matching: find.text('结束')));
    await settle(tester, 2);
    await tester.tap(find.text('删除任务…'));
    await settle(tester, 2);
    await tester.tap(find.text('删除'));
    await settle(tester, 3);
    expect(calls(backend, 'DELETE', 'taskboard/${task['id']}'), hasLength(1));
    expect(find.text('进行中 6'), findsOneWidget);
    expect(find.text('结束 2'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('派发 posts the target and the brief; a refusal comes back as a SnackBar; 收回', (tester) async {
    final backend = await openTasks(tester);
    final task = await openTask(tester, backend, '设置页加代理开关');
    final path = 'taskboard/${task['id']}/dispatch';
    backend.dispatchRefusal = '领航还没开始，先在领航页打开它';
    await tester.tap(find.widgetWithText(TextButton, '派发'));
    await settle(tester, 2);
    expect(find.textContaining('读任务、写进展、勾验收标准、交回结果'), findsOneWidget);
    for (final label in ['让领航安排', 'coderfleet · claude-work', 'coderfleet · codex-2', 'reminis-app · claude-2', '会话：给启动流程补上集成测试']) { expect(find.text(label), findsOneWidget); }
    final brief = tester.widget<TextField>(briefField).controller!.text;
    expect(brief, '**设置页加代理开关**\n\n${task['goal']}');
    await tester.tap(find.text('派出去'));
    await settle(tester, 3);
    // 领航 picks its own way: no 打法 to choose, none posted.
    expect(find.text('打法'), findsNothing);
    expect(calls(backend, 'POST', path).single['body'], {'target': {'kind': 'lead'}, 'brief': brief});
    expect(find.widgetWithText(SnackBar, '领航还没开始，先在领航页打开它'), findsOneWidget);

    // 再改改 brings back what was written.
    await tester.tap(find.text('再改改'));
    await settle(tester, 2);
    await tester.tap(find.text('coderfleet · codex-2'));
    await tester.pump();
    // An account: the 打法 show, the first that works in a branch picked, with what it means; another is picked by a tap.
    expect(find.text('打法'), findsOneWidget);
    expect(tester.widget<ChoiceChip>(find.byKey(const ValueKey('playbook:bug'))).selected, isTrue);
    expect(find.text('在独立分支上做，交回前自查一遍，你收下才合并'), findsOneWidget);
    await tester.ensureVisible(find.byKey(const ValueKey('playbook:investigate')));
    await tester.tap(find.byKey(const ValueKey('playbook:investigate')));
    await tester.pump();
    expect(find.text('直接在项目目录里做，做完交回结果'), findsOneWidget);
    await tester.enterText(briefField, '只看开关的部分');
    await tester.tap(find.text('派出去'));
    await settle(tester, 3);
    expect(calls(backend, 'POST', path).last['body'], {'target': {'kind': 'account', 'project': 'coderfleet', 'account': 'codex-2'}, 'brief': '只看开关的部分', 'playbook': 'investigate'});
    expect(find.text('独立分支'), findsNothing);
    // The dispatch says the 打法 it was handed with.
    expect(find.text('只查不改'), findsOneWidget);
    expect(find.text('在做'), findsOneWidget);
    expect(find.descendant(of: find.byType(TaskScreen), matching: find.text('进行中')), findsOneWidget);

    await tester.tap(find.text('收回'));
    await settle(tester, 3);
    final dispatch = (backend.tasks!.firstWhere((item) => item['id'] == task['id'])['dispatches'] as List).last as Map;
    expect(calls(backend, 'POST', 'taskboard/${task['id']}/dispatches/${dispatch['id']}/recall'), hasLength(1));
    // The dispatch's state, and the 记录 line saying so.
    expect(find.text('收回了'), findsNWidgets(2));
    await teardown(tester);
  });

  testWidgets('a task says what it is part of and what it waits for, both picked from the board; its parent lists it; a blocked one is dispatched only after asking', (tester) async {
    final backend = await openTasks(tester);
    final task = await openTask(tester, backend, '写周报模板');
    final spec = backend.tasks!.firstWhere((item) => item['title'] == '设置页加代理开关');
    final path = 'taskboard/${task['id']}';
    expect(find.text('不属于别的任务'), findsOneWidget);
    expect(find.text('不用等别的任务'), findsOneWidget);
    // What it waits for: picked from the other tasks.
    await tester.tap(find.byKey(const ValueKey('waits')));
    await settle(tester, 2);
    expect(find.text('要等哪些任务结束（点一下加上，再点去掉）'), findsOneWidget);
    expect(find.byKey(ValueKey('pick:${task['id']}')), findsNothing, reason: 'not itself');
    await tester.tap(find.byKey(ValueKey('pick:${spec['id']}')));
    await settle(tester, 3);
    expect(calls(backend, 'PUT', path).last['body'], {'blockedBy': [spec['id']]});
    expect(find.text('被挡着：要等 设置页加代理开关'), findsOneWidget);
    // What it is a part of.
    await tester.tap(find.byKey(const ValueKey('parent')));
    await settle(tester, 2);
    await tester.tap(find.byKey(ValueKey('pick:${spec['id']}')));
    await settle(tester, 3);
    expect(calls(backend, 'PUT', path).last['body'], {'parent': spec['id']});
    expect(find.text('属于：设置页加代理开关'), findsOneWidget);
    // Dispatching it asks first; 取消 sends nothing, 仍然派 sends it with force.
    Future<void> send() async {
      await tester.tap(find.widgetWithText(TextButton, '派发'));
      await settle(tester, 2);
      await tester.tap(find.text('coderfleet · codex-2'));
      await tester.pump();
      await tester.tap(find.text('派出去'));
      await settle(tester, 3);
    }
    await send();
    expect(find.text('它还被挡着'), findsOneWidget);
    expect(find.text('要等 设置页加代理开关结束。现在就派？'), findsOneWidget);
    await tester.tap(find.text('取消'));
    await settle(tester, 2);
    expect(calls(backend, 'POST', '$path/dispatch'), isEmpty);
    await send();
    await tester.tap(find.text('仍然派'));
    await settle(tester, 3);
    expect(calls(backend, 'POST', '$path/dispatch').single['body']['force'], true);
    // Its parent lists it, and says it is still in the way of nothing or blocked.
    final view = Task.fromJson((await backend.taskJson(spec['id'] as String)));
    expect([for (final child in view.children) (child.title, child.blocked)], [('写周报模板', true)]);

    // The spec's own page: 自动往下做, and once every task under it has ended, its integration branch to take in or throw away.
    await tester.pageBack();
    await settle(tester, 3);
    await openTask(tester, backend, '设置页加代理开关');
    final specPath = 'taskboard/${spec['id']}';
    await tester.ensureVisible(find.byKey(const ValueKey('auto')));
    expect(tester.widget<SwitchListTile>(find.byKey(const ValueKey('auto'))).value, isFalse);
    await tester.tap(find.byKey(const ValueKey('auto')));
    await settle(tester, 3);
    expect(calls(backend, 'PUT', specPath).last['body'], {'auto': true});
    expect(tester.widget<SwitchListTile>(find.byKey(const ValueKey('auto'))).value, isTrue);
    spec['integration'] = {'project': 'coderfleet', 'branch': 'cf/spec-1', 'directory': '/w', 'base': 'abc', 'baseBranch': 'main'};
    await tester.pump(const Duration(seconds: 16));
    await settle(tester, 3);
    expect(find.text('核对通过的任务先合到集成分支 cf/spec-1'), findsOneWidget);
    expect(find.text('收下（合并）'), findsNothing);
    task['status'] = 'done';
    await tester.pump(const Duration(seconds: 16));
    await settle(tester, 3);
    expect(find.text('都做完了，等你收下'), findsOneWidget);
    await tester.ensureVisible(find.text('收下（合并）'));
    await tester.tap(find.text('收下（合并）'));
    await settle(tester, 3);
    expect(calls(backend, 'POST', '$specPath/integration/accept'), hasLength(1));
    expect(find.text('都做完了，等你收下'), findsNothing);
    await teardown(tester);
  });

  testWidgets('a task still 待开始 shows 进行中 once a dispatch has started it; a refused one leaves it 待开始', (tester) async {
    final backend = await openTasks(tester);
    await openTask(tester, backend, '写周报模板');
    Finder page(String text) => find.descendant(of: find.byType(TaskScreen), matching: find.text(text));
    expect(page('待开始'), findsOneWidget);
    backend.dispatchRefusal = '这个对话已经不在了';
    await tester.tap(find.widgetWithText(TextButton, '派发'));
    await settle(tester, 2);
    expect(find.textContaining('任务会变成「进行中」；派出去的都交回了，就变成「结束」'), findsOneWidget);
    await tester.tap(find.text('coderfleet · codex-2'));
    await tester.pump();
    await tester.tap(find.text('派出去'));
    await settle(tester, 3);
    expect(page('待开始'), findsOneWidget, reason: 'not sent, not started');
    await tester.tap(find.text('再改改'));
    await settle(tester, 2);
    await tester.tap(find.text('派出去'));
    await settle(tester, 3);
    expect(page('进行中'), findsOneWidget);
    expect(page('待开始'), findsNothing);
    await teardown(tester);
  });

  testWidgets('a branch dispatch: tag, where it stands, what it changed, 收下 merges it', (tester) async {
    final backend = await openTasks(tester);
    final task = await openTask(tester, backend, '领航卡片引用位置统一');
    final base = 'taskboard/${task['id']}/dispatches/d51';
    expect(find.text('独立分支'), findsOneWidget);
    expect(find.text('自查通过，等你收下'), findsOneWidget);
    expect(calls(backend, 'GET', '$base/changes'), hasLength(1));
    expect(find.text('改了 3 个文件 +81 −15'), findsOneWidget);
    expect(find.text('mobile/test/lead_quote_test.dart'), findsNothing);
    await tester.tap(find.text('改了 3 个文件 +81 −15'));
    await tester.pump();
    expect(find.text('mobile/test/lead_quote_test.dart'), findsOneWidget);
    expect(find.text('新'), findsOneWidget);
    // A refresh in the same state reads the changes no more.
    await tester.pump(const Duration(seconds: 16));
    await settle(tester, 3);
    expect(calls(backend, 'GET', '$base/changes'), hasLength(1));
    // Back to work: the job's state changed, so they are read again.
    ((task['dispatches'] as List).single['job'] as Map)..['state'] = 'working'..['review'] = '';
    (task['dispatches'] as List).single['stand'] = {'who': 'ai', 'says': '在分支里做'};
    await tester.pump(const Duration(seconds: 16));
    await settle(tester, 3);
    expect(find.text('在分支里做'), findsOneWidget);
    expect(find.text('收下（合并）'), findsNothing);
    expect(calls(backend, 'GET', '$base/changes'), hasLength(2));
    ((task['dispatches'] as List).single['job'] as Map)['state'] = 'waiting';
    (task['dispatches'] as List).single['stand'] = {'who': 'you', 'says': '停下来等你'};
    await tester.pump(const Duration(seconds: 16));
    await settle(tester, 3);
    expect(find.text('停下来等你'), findsOneWidget);

    // A refusal comes back as a SnackBar; then 收下 goes through.
    backend.settleRefusal = '工作目录里还有没提交的改动。';
    await tester.tap(find.text('收下（合并）'));
    await settle(tester, 3);
    expect(find.widgetWithText(SnackBar, '工作目录里还有没提交的改动。'), findsOneWidget);
    await tester.tap(find.text('收下（合并）'));
    await settle(tester, 3);
    expect(calls(backend, 'POST', '$base/accept'), hasLength(2));
    expect(find.text('已收下：改动合并回去了'), findsOneWidget);
    expect(find.text('交回了'), findsOneWidget);
    expect(find.text('收下（合并）'), findsNothing);
    expect(find.text('改了 3 个文件 +81 −15'), findsNothing);
    await teardown(tester);
  });

  testWidgets('丢弃 asks first; a branch dispatch with a note says why no branch was opened', (tester) async {
    final backend = await openTasks(tester);
    final task = await openTask(tester, backend, '领航卡片引用位置统一');
    final base = 'taskboard/${task['id']}/dispatches/d51';
    await tester.tap(find.text('丢弃'));
    await settle(tester, 2);
    expect(find.text('丢掉这次改动？分支会删掉，找不回来。'), findsOneWidget);
    await tester.tap(find.text('取消'));
    await settle(tester, 2);
    expect(calls(backend, 'POST', '$base/discard'), isEmpty);
    await tester.tap(find.text('丢弃'));
    await settle(tester, 2);
    await tester.tap(find.descendant(of: find.byType(AlertDialog), matching: find.text('丢弃')));
    await settle(tester, 3);
    expect(calls(backend, 'POST', '$base/discard'), hasLength(1));
    expect(find.text('改动已丢弃，分支删掉了'), findsOneWidget);
    expect(find.text('收回了'), findsOneWidget);

    // A branch was wanted, none could be opened: the reason, muted, and no job.
    (task['dispatches'] as List).add({'id': 'd52', 'target': {'kind': 'account', 'project': 'coderfleet', 'account': 'codex-2'}, 'name': 'codex-2', 'brief': '再试一次。',
      'state': 'running', 'at': currentTime().toUtc().toIso8601String(), 'branchNote': '项目不是 git 仓库，就在项目目录里做了'});
    await tester.pump(const Duration(seconds: 16));
    await settle(tester, 3);
    expect(find.text('项目不是 git 仓库，就在项目目录里做了'), findsOneWidget);
    expect(calls(backend, 'GET', 'taskboard/${task['id']}/dispatches/d52/changes'), isEmpty);
    await teardown(tester);
  });

  testWidgets('branch work handed back: its result and one line 「交回了 · …」 with the branch status; 丢弃 ends the task with the result kept', (tester) async {
    final backend = await openTasks(tester);
    final task = await openTask(tester, backend, '对话列表显示未读数');
    Finder page(String text) => find.descendant(of: find.byType(TaskScreen), matching: find.text(text));
    expect(page('进行中'), findsOneWidget);
    expect(page('在做'), findsOneWidget);
    expect(page('交回了 · 自查通过，等你收下'), findsOneWidget);
    expect(page('交回了，等你收下或丢弃'), findsNothing, reason: 'one line says both');
    expect(find.textContaining(RegExp(r'派出 · .+ 交回$')), findsOneWidget);
    expect(find.text('未读数做好了：每行右侧显示，点开对话清零。补了 3 条测试，全过。', findRichText: true), findsOneWidget);
    expect(find.text('改了 2 个文件 +27 −5'), findsOneWidget);
    for (final label in ['收下（合并）', '丢弃', '收回']) { expect(find.text(label), findsOneWidget); }

    await tester.tap(find.text('丢弃'));
    await settle(tester, 2);
    await tester.tap(find.descendant(of: find.byType(AlertDialog), matching: find.text('丢弃')));
    await settle(tester, 3);
    expect(calls(backend, 'POST', 'taskboard/${task['id']}/dispatches/d71/discard'), hasLength(1));
    expect(find.textContaining('交回了 ·'), findsNothing);
    expect(find.textContaining('没有合并：改动已丢弃', findRichText: true), findsOneWidget);
    expect(find.textContaining('未读数做好了', findRichText: true), findsOneWidget);
    expect(page('结束'), findsOneWidget);
    expect(find.text('收下（合并）'), findsNothing);
    await teardown(tester);
  });

  testWidgets('派发 to an account or a conversation: a 打法 that works in a branch is picked by default and posted', (tester) async {
    final backend = await openTasks(tester);
    final task = await openTask(tester, backend, '写周报模板');
    await tester.tap(find.widgetWithText(TextButton, '派发'));
    await settle(tester, 2);
    expect(find.text('打法'), findsNothing);
    bool picked() => tester.widget<ChoiceChip>(find.byKey(const ValueKey('playbook:bug'))).selected;
    await tester.tap(find.text('会话：给启动流程补上集成测试'));
    await tester.pump();
    expect(picked(), isTrue);
    await tester.tap(find.text('coderfleet · claude-work'));
    await tester.pump();
    expect(picked(), isTrue);
    await tester.tap(find.text('派出去'));
    await settle(tester, 3);
    expect(calls(backend, 'POST', 'taskboard/${task['id']}/dispatch').single['body']['playbook'], 'bug');
    // The dispatch is tagged with its 打法 in place of 独立分支.
    expect(find.text('修 bug'), findsOneWidget);
    expect(find.text('在分支里做'), findsOneWidget);
    expect(find.text('改了 1 个文件 +3 −1'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('a refresh while a sheet is open keeps what is typed in it', (tester) async {
    final backend = await openTasks(tester);
    final task = await openTask(tester, backend, '写周报模板');
    await tester.tap(find.widgetWithText(TextButton, '编辑').first);
    await settle(tester, 2);
    await tester.enterText(find.byType(TextField), '每周五写，三段：做了什么');
    // Elsewhere the task changed; the periodic read brings it in.
    task['title'] = '写周报模板（改过）';
    final reads = calls(backend, 'GET', 'taskboard').length;
    await tester.pump(const Duration(seconds: 16));
    await settle(tester, 3);
    expect(calls(backend, 'GET', 'taskboard').length, greaterThan(reads));
    expect(find.text('写周报模板（改过）'), findsOneWidget);
    expect(tester.widget<TextField>(find.byType(TextField)).controller!.text, '每周五写，三段：做了什么');
    await tester.tap(find.text('保存'));
    await settle(tester, 3);
    expect(calls(backend, 'PUT', 'taskboard/${task['id']}').single['body'], {'goal': '每周五写，三段：做了什么'});
    expect(find.text('每周五写，三段：做了什么'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('a refresh keeps where the list was scrolled to', (tester) async {
    final backend = await openTasks(tester);
    tester.view.physicalSize = const Size(390, 844);
    await tester.pump();
    await tester.drag(find.text('设置页加代理开关'), const Offset(0, -300));
    await settle(tester, 2);
    final list = find.byKey(const PageStorageKey('tasks'));
    final before = tester.state<ScrollableState>(find.descendant(of: list, matching: find.byType(Scrollable)).first).position.pixels;
    expect(before, greaterThan(100));
    final reads = calls(backend, 'GET', 'taskboard').length;
    await tester.pump(const Duration(seconds: 16));
    await settle(tester, 3);
    expect(calls(backend, 'GET', 'taskboard').length, greaterThan(reads));
    expect(tester.state<ScrollableState>(find.descendant(of: list, matching: find.byType(Scrollable)).first).position.pixels, before);
    await teardown(tester);
  });

  testWidgets('打开对话 on a dispatch opens its conversation; one the list does not show is said so', (tester) async {
    tester.view.physicalSize = const Size(1000, 3200);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final backend = FakeBackend()..seedTasks();
    final known = backend.conversation('coderfleet', '端口读环境变量');
    final task = backend.tasks!.firstWhere((item) => item['title'] == '领航卡片引用位置统一');
    ((task['dispatches'] as List).single as Map)['conversationId'] = 'gone00000000';
    await pumpApp(tester, backend);
    await tester.tap(find.byTooltip('任务'));
    await settle(tester, 4);
    await openTask(tester, backend, '领航卡片引用位置统一');
    await tester.tap(find.text('打开对话'));
    await settle(tester, 2);
    expect(find.text('这个对话不在列表里了'), findsOneWidget);
    expect(find.byType(ChatScreen), findsNothing);
    ((task['dispatches'] as List).single as Map)['conversationId'] = known['id'];
    await tester.pump(const Duration(seconds: 16));
    await settle(tester, 3);
    await tester.tap(find.text('打开对话'));
    await settle(tester, 4);
    expect(find.byType(ChatScreen), findsOneWidget);
    await teardown(tester);
  });

  group('60 projects', () {
    /// The list at iPhone size, on a workspace of 60 projects.
    Future<FakeBackend> openMany(WidgetTester tester) async {
      tester.view.physicalSize = const Size(390, 844);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      final backend = FakeBackend()..seedManyProjects();
      await pumpApp(tester, backend);
      await tester.tap(find.byTooltip('任务'));
      await settle(tester);
      return backend;
    }
    final sheet = find.byKey(const ValueKey('project-sheet'));
    Finder inSheet(String text) => find.descendant(of: sheet, matching: find.text(text));

    testWidgets('the filter is one line and the first task shows on the first screen', (tester) async {
      await openMany(tester);
      expect(find.text('全部任务'), findsOneWidget);
      expect(tester.getSize(filterPill).height, lessThan(40));
      expect(find.text('agy-lab'), findsNothing);
      expect(tester.getBottomLeft(find.text('修复双端消息时间')).dy, lessThan(400));
      await teardown(tester);
    });

    testWidgets('the filter sheet: order and counts as the backend gave them, 其他项目 folded, search, pick, 无项目, ✕, reopening resets', (tester) async {
      final backend = await openMany(tester);
      await tester.tap(filterPill);
      await settle(tester, 2);
      expect(find.text('筛选任务'), findsOneWidget);
      final texts = [for (final text in tester.widgetList<Text>(find.descendant(of: sheet, matching: find.byType(Text)))) text.data];
      // 定时 runs count too (two of the seeded tasks are coderfleet's).
      expect(texts, ['全部任务', '16', '无项目', '2', 'coderfleet', '9', 'byclaw-harness', '2', 'deepseek-harness', '1', 'littlewhen', '1', 'reminis-app', '1', '其他项目（55）']);
      expect(find.byIcon(Icons.check), findsOneWidget);
      await tester.tap(inSheet('其他项目（55）'));
      await settle(tester, 2);
      expect(rowLabels(tester, sheet).sublist(7, 10), ['其他项目（55）', 'a-very-long-project-name-for-the-internal-quarterly-reporting-dashboard', 'agy-lab']);

      // A search matches every project, flat, in the backend's order.
      await tester.enterText(searchField, 'by');
      await settle(tester, 2);
      expect(rowLabels(tester, sheet), ['byclaw-harness', 'by-framework-java', 'by-framework-ts', 'byai-service', 'ByClaw-docs', 'hobby-site']);
      // A refresh keeps what is typed and what it narrowed to.
      final reads = calls(backend, 'GET', 'taskboard').length;
      await tester.pump(const Duration(seconds: 16));
      await settle(tester, 3);
      expect(calls(backend, 'GET', 'taskboard').length, greaterThan(reads));
      expect(tester.widget<TextField>(searchField).controller!.text, 'by');
      expect(rowLabels(tester, sheet), hasLength(6));
      await tester.enterText(searchField, 'zzz');
      await settle(tester, 2);
      expect(find.text('没有匹配的项目'), findsOneWidget);
      await tester.enterText(searchField, 'BYCLAW-H');
      await settle(tester, 2);
      await tester.tap(inSheet('byclaw-harness'));
      await settle(tester, 2);
      expect(sheet, findsNothing);
      expect(find.text('项目：byclaw-harness'), findsOneWidget);
      expect(find.text('harness 冷启动超时'), findsOneWidget);
      expect(find.text('修复双端消息时间'), findsNothing);

      await pickFilter(tester, '无项目');
      expect(find.text('无项目'), findsOneWidget);
      expect(find.text('写周报模板'), findsOneWidget);
      expect(find.text('结束 1'), findsOneWidget);
      expect(find.text('修复双端消息时间'), findsNothing);

      await tester.tap(find.byTooltip('清除筛选'));
      await settle(tester, 2);
      expect(find.text('全部任务'), findsOneWidget);
      expect(find.text('修复双端消息时间'), findsOneWidget);

      // The filter lives only while the list is open.
      await pickFilter(tester, 'littlewhen');
      expect(find.text('项目：littlewhen'), findsOneWidget);
      await tester.pageBack();
      await settle(tester, 3);
      await tester.tap(find.byTooltip('任务'));
      await settle(tester);
      expect(find.text('全部任务'), findsOneWidget);
      expect(find.text('修复双端消息时间'), findsOneWidget);
      await teardown(tester);
    });

    testWidgets('放到哪个项目 sends the project, keeps the filter, and the list says where the task went', (tester) async {
      final backend = await openMany(tester);
      await pickFilter(tester, 'coderfleet');
      final task = await openTask(tester, backend, '设置页加代理开关');
      await tester.tap(find.text('coderfleet'));
      await settle(tester, 2);
      expect(find.text('放到哪个项目'), findsOneWidget);
      expect(find.text('全部任务'), findsNothing);
      expect(rowLabels(tester, sheet).take(7), ['无项目', 'coderfleet', 'byclaw-harness', 'deepseek-harness', 'littlewhen', 'reminis-app',
        'a-very-long-project-name-for-the-internal-quarterly-reporting-dashboard']);
      expect(find.descendant(of: find.byKey(const ValueKey('pick:coderfleet')), matching: find.byIcon(Icons.check)), findsOneWidget);
      await tester.enterText(searchField, 'LAB');
      await settle(tester, 2);
      expect(rowLabels(tester, sheet), ['agy-lab']);
      await tester.tap(inSheet('agy-lab'));
      await settle(tester, 3);
      expect(calls(backend, 'PUT', 'taskboard/${task['id']}').single['body'], {'project': 'agy-lab'});
      // The task's page stays, in its new project.
      expect(find.text('设置页加代理开关'), findsOneWidget);
      expect(find.text('agy-lab'), findsOneWidget);
      await tester.pageBack();
      await settle(tester, 3);
      expect(find.text('项目：coderfleet'), findsOneWidget);
      expect(find.text('已移到 agy-lab，当前筛选里看不到它'), findsOneWidget);
      expect(find.text('设置页加代理开关'), findsNothing);
      // Another filter takes the hint away.
      await tester.tap(find.byTooltip('清除筛选'));
      await settle(tester, 2);
      expect(find.textContaining('已移到'), findsNothing);
      await teardown(tester);
    });

    testWidgets('派发 lists the task\'s own project\'s accounts right after 领航, narrows by a search a refresh keeps, and posts the pick', (tester) async {
      final backend = await openMany(tester);
      await pickFilter(tester, 'littlewhen');
      final task = await openTask(tester, backend, '墨水屏字形刷机验证');
      await tester.tap(find.widgetWithText(TextButton, '派发'));
      await settle(tester, 2);
      final list = find.byKey(const ValueKey('dispatch-targets'));
      expect(rowLabels(tester, list).take(4), ['让领航安排', 'littlewhen · claude-1', 'coderfleet · claude-work', 'coderfleet · codex-2']);
      expect(find.descendant(of: find.byKey(const ValueKey('target:让领航安排')), matching: find.byIcon(Icons.check)), findsOneWidget);
      // The brief and the buttons are on screen without scrolling past the targets.
      expect(tester.getBottomLeft(briefField).dy, lessThan(844));
      expect(tester.getBottomLeft(find.text('派出去')).dy, lessThan(844));
      final brief = tester.widget<TextField>(briefField).controller!.text;

      await tester.enterText(searchField, 'Reminis');
      await settle(tester, 2);
      expect(rowLabels(tester, list), ['reminis-app · claude-2']);
      await tester.tap(find.text('reminis-app · claude-2'));
      await settle(tester, 2);
      final reads = calls(backend, 'GET', 'taskboard').length;
      await tester.pump(const Duration(seconds: 16));
      await settle(tester, 3);
      expect(calls(backend, 'GET', 'taskboard').length, greaterThan(reads));
      expect(tester.widget<TextField>(searchField).controller!.text, 'Reminis');
      expect(find.descendant(of: find.byKey(const ValueKey('target:reminis-app · claude-2')), matching: find.byIcon(Icons.check)), findsOneWidget);
      // A search that hides the pick still says whom it goes to.
      await tester.enterText(searchField, 'tool-0');
      await settle(tester, 2);
      expect(find.text('派给：reminis-app · claude-2'), findsOneWidget);
      await tester.tap(find.text('派出去'));
      await settle(tester, 3);
      expect(calls(backend, 'POST', 'taskboard/${task['id']}/dispatch').single['body'],
          {'target': {'kind': 'account', 'project': 'reminis-app', 'account': 'claude-2'}, 'brief': brief, 'playbook': 'bug'});
      await teardown(tester);
    });
  });
}
