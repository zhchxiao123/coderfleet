import 'dart:convert';
import 'dart:io';

import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fake_backend.dart';
import 'notifications_test.dart'
    show FakeNotifier, lifecycle, background, foreground;
import 'test_app.dart';

const title = '检查登录流程';
const proof = '登录授权 2/2 用例通过';

Map<String, dynamic> boardWith(List<Map<String, dynamic>> tasks) => {
  'channels': [
    {
      'id': 'project:app',
      'name': 'app',
      'automatic': true,
      'projects': ['app'],
    },
  ],
  'accounts': {
    'app': ['alice', 'bob'],
  },
  'tasks': tasks,
  'brief': ['t1'],
};

void main() {
  testWidgets('成果是任务上的一张单子：领航写的从它的目录打开，对话发的按那一轮打开，不按文件名分组', (tester) async {
    tester.view.physicalSize = const Size(390, 844);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final b = FakeBackend()..seedLead();
    b.sentFiles['sidebar.html'] = '<p>Sidebar demo</p>'.codeUnits;
    b.leadFiles['deliverables/d1/对比.md'] = utf8.encode('# 对比\n\n方案 B 更省事');
    const original = 'CoderFleet 双端侧边栏可点击原型';
    const stale = '当时文件打不开，未能逐项核对。';
    final t = <String,dynamic>{
      'id':'d1','title':'app','channel':'project:app','status':'done','label':'已完成','guide':'已完成，随时可以回看成果。',
      'summary':'侧边栏原型做好了，桌面和手机都能点',
      'updated': '2026-12-14T00:25:00Z',
      'workers':[{
        'id':'w','name':original,'state':'review','project':'app','account':'alice','part':{'steps':['制作原型']},
        'files':['sidebar.html','mobile-review.png'], 'fileTurns':{'sidebar.html':'turn1'},
      }],
      'deliverables':[
        {'name':'对比.md','path':'deliverables/d1/对比.md','source':'lead','by':'领航','at':'2026-12-14T00:20:00Z'},
        {'name':'sidebar.html','path':'sidebar.html','source':'conversation','by':original,'turn':'turn1','project':'app'},
        {'name':'mobile-review.png','path':'mobile-review.png','source':'conversation','by':original,'turn':'','project':'app'},
      ],
      'history':[
        {'text':'你确认完成','at':'2026-12-14T00:25:00Z','kind':'you'},
        {'text':stale,'at':'2026-12-13T23:48:00Z','kind':'check'},
      ],
    };
    b.lead!['board'] = boardWith([t]);
    await pumpApp(tester,b);
    await workspacePage(tester,'任务');
    Future<void> tap(String name) async {
      final f = find.text(name).first;
      await tester.ensureVisible(f);
      await settle(tester, 2);
      await tester.tap(f);
      await settle(tester);
    }
    await tap('历史 1');
    await tap(original);
    expect(find.text('已完成'), findsOneWidget);
    expect(find.text('侧边栏原型做好了，桌面和手机都能点'), findsOneWidget);
    // One list, each file under its own name and who wrote or sent it; none grouped by what its name says.
    expect(find.textContaining('领航 写的'), findsOneWidget);
    expect(find.textContaining('$original 发的'), findsNWidgets(2));
    expect(find.text('手机截图'), findsNothing);
    expect(find.text(stale), findsNothing);
    final shots = Platform.environment['CF_NAV_SHOTS'] ?? '';
    if (shots.isNotEmpty) await screenshot(tester,'$shots/new-mobile-done.png');
    await tap('对比.md');
    expect(find.textContaining('方案 B 更省事'), findsOneWidget);
    expect(b.queries.any((q) => q.path.endsWith('/lead/files') && q.queryParameters['path'] == 'deliverables/d1/对比.md' && q.queryParameters.containsKey('preview')), isTrue);
    await tester.pageBack();
    await settle(tester);
    await tap('sidebar.html');
    await tap('源码');
    expect(find.text('<p>Sidebar demo</p>'), findsOneWidget);
    expect(b.queries.any((q) => q.path.endsWith('/turns/turn1/files') && q.queryParameters['preview']=='1'),isTrue);
    await tester.pageBack();
    await settle(tester);
    await tap('mobile-review.png');
    expect(find.textContaining('找不到这个文件是哪一轮发的'),findsOneWidget);
    await tester.pump(const Duration(seconds: 6));
    await settle(tester);
    // What happened on the way is folded into 过程.
    await tester.tap(find.byKey(const ValueKey('taskProcess')));
    await settle(tester);
    await tester.scrollUntilVisible(find.text(stale), 120,
        scrollable: find.descendant(of:find.byKey(const ValueKey('d1')),matching:find.byType(Scrollable)).first);
    await settle(tester);
    if (shots.isNotEmpty) await screenshot(tester,'$shots/new-mobile-history.png');
    expect(find.text(stale), findsOneWidget);
    expect(b.requests.where((r)=>r['path']=='lead/board'),isEmpty);
    await teardown(tester);
  });

  testWidgets('领航直接聊天，派发后查看任务、已交回的执行对话和待验收成果', (tester) async {
    tester.view.physicalSize = const Size(390, 844);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final b = FakeBackend();
    final worker = b.seedLead()['login']!;
    final tasks = <Map<String, dynamic>>[];
    b.leadItems.clear();
    b.lead!.addAll({'board': boardWith(tasks), 'watching': [], 'working': null, 'step': ''});
    await pumpApp(tester, b, openHistory: false);
    await workspacePage(tester, '领航');
    expect(find.byKey(const ValueKey('leadWait')), findsNothing);
    expect(find.byKey(const ValueKey('leadRunning')), findsNothing);
    expect(find.textContaining('领航简报'), findsNothing);
    await tester.enterText(find.byType(EditableText).last, '检查登录流程，跑完用例交给我验收。');
    await tester.pump();
    await tester.tap(find.byTooltip('发送'));
    await settle(tester);
    expect(b.leadItems.single['type'], 'user');
    b.addTurn(worker['id'],{'prompt':'核对登录授权跳转和会话恢复。','answer':'已在桌面和手机核对，两个用例都通过了。'});
    worker.addAll({'taskId':'t1', 'taskTitle':title, 'dispatched':true});
    tasks.add({
      'id':'t1','title':title,'channel':'project:app','status':'wait','phase':'accept','label':'待验收','ready':true,'canFinish':true,
      'guide':'成果在下面。看过没问题就确认完成；哪里不对，在最下面直接说。','line':'已核对，等你验收',
      'summary':proof, 'conversations':[worker['id']],
      'workers':[
        {'id':worker['id'],'name':'修登录页','project':'app','part':{'check':'检查授权跳转'},
          'state':'review','result':'授权跳转和会话恢复正常。'},
      ],
    });
    b.leadItems.add({'type':'lead','id':'dispatch','taskId':'t1','text':'已派发登录检查。'});
    b.leadItems.add({'type':'lead','id':'delivery','taskId':'t1','text':'两项检查都通过了。执行对话已交回，验收依据放在任务里了。'});
    b.changed();
    await settle(tester);
    final shots=Platform.environment['CF_NAV_SHOTS'] ?? '';
    Future<void> capture(String name) async {
      if (shots.isNotEmpty) await screenshot(tester,'$shots/$name.png');
    }
    // The task is one chip under the latest reply about it (its title and where it stands), not a card repeating the reply.
    expect(find.byKey(const ValueKey('ticket:t1')),findsOneWidget);
    expect(find.descendant(of: find.byKey(const ValueKey('ticket:t1')), matching: find.text(title)),findsOneWidget);
    expect(find.text(proof),findsNothing);
    await capture('phone-lead');
    await tester.tap(find.byTooltip('打开侧栏'));
    await settle(tester);
    await capture('phone-drawer');
    await tester.binding.handlePopRoute();
    await settle(tester);
    await tester.tap(find.byTooltip('待办 1'));
    await settle(tester);
    await tester.tap(find.text('验收 · $title'));
    await settle(tester);
    expect(find.text('待验收'), findsWidgets);
    await capture('new-mobile-review');
    await tester.enterText(find.byKey(const ValueKey('taskReply')), '等待确认的草稿');
    await tester.testTextInput.receiveAction(TextInputAction.done);
    await settle(tester);
    expect(find.text('修登录页'), findsNothing);
    await tester.tap(find.text('执行对话'));
    await settle(tester);
    await tester.scrollUntilVisible(find.text('修登录页'), 200, scrollable:find.descendant(of:find.byKey(const ValueKey('t1')),matching:find.byType(Scrollable)).first);
    await tester.tap(find.text('修登录页'));
    await settle(tester);
    expect(find.text('领航派发 · $title'), findsOneWidget);
    expect(find.text('已交回 · 任务待验收'), findsOneWidget);
    await capture('phone-worker');
    await tester.tap(find.text('查看任务 ›'));
    await settle(tester);
    expect(find.text('等待确认的草稿'),findsOneWidget);
    expect(find.text(proof),findsOneWidget);
    expect(find.textContaining('看过没问题就确认完成'), findsOneWidget);
    await capture('phone-results');
    expect(b.requests.where((r)=>r['path']=='lead/board'),isEmpty);
    final actions = <Map<String, dynamic>>[];
    b.boardAction = (body) {
      actions.add(body);
      tasks.single.addAll({'status':'done','phase':'','label':'已完成','ready':false});
      return 't1';
    };
    await tester.tap(find.text('确认完成'));
    await settle(tester);
    expect(actions, [{'action':'done', 'id':'t1', 'checkCommit': true}]);
    expect(find.text('已完成'), findsOneWidget);
    await workspacePage(tester, '对话');
    expect(find.text('领航派发 · $title'), findsOneWidget);
    expect(find.text('我发起的'), findsNothing);
    await teardown(tester);
  });

  testWidgets('项目列表复用后端顺序，搜索打开全部项目，取消置顶后重新归类', (tester) async {
    tester.view.physicalSize = const Size(390, 844);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final b = FakeBackend()..seedLead();
    const names = ['unused-demo', 'tasks-only', 'pin-only', 'orbit-stopped', 'coderfleet'];
    const visible = ['project:orbit-stopped', 'project:tasks-only', 'project:coderfleet'];
    final pins = <String>{};
    void refresh() {
      b.lead!['board'] = boardWith([])
        ..['channels'] = [
          for (final name in names)
            {
              'automatic': true,
              'name': name,
              'id': 'project:$name',
              'pinned': pins.contains('project:$name'),
            },
          {
            'id': 'custom',
            'name': '发布验证',
            'projects': ['unused-demo'],
          },
        ]
        ..['projectShortcuts'] = [...pins, ...visible.where((id) => !pins.contains(id))];
    }

    refresh();
    b.boardAction = (body) {
      expect(body['action'], 'pinProject');
      final id = body['channel'] as String;
      if (body['pinned'] == true) {
        pins.add(id);
      } else {
        pins.remove(id);
      }
      refresh();
      return id;
    };
    await pumpApp(tester, b);
    Future<void> tap(Finder f) async {
      await tester.tap(f);
      await settle(tester, 4);
      expect(tester.takeException(), isNull);
    }

    List<String> rows() =>
        tester.widgetList<Text>(find.textContaining('项目 · ')).map((e) => e.data!).toList();
    await workspacePage(tester, '领航');
    await tap(find.text('全部'));
    const orig = ['项目 · orbit-stopped', '项目 · tasks-only', '项目 · coderfleet'];
    expect(rows(), orig);
    expect(find.text('# 发布验证'), findsOneWidget);
    final box = find.byType(EditableText).last;
    await tap(find.text('查看全部项目'));
    await tester.enterText(box, 'UNUSED');
    await tester.pump();
    expect(rows(), ['项目 · unused-demo']);
    await tap(find.text('项目 · unused-demo'));
    await tap(find.text('unused-demo').first);
    expect(rows(), orig);
    await tap(find.text('查看全部项目'));
    await tester.enterText(box, 'pin-only');
    await tester.pump();
    await tap(find.byTooltip('置顶 · pin-only'));
    expect(find.byTooltip('取消置顶 · pin-only'), findsOneWidget);
    await tap(find.text('项目 · pin-only'));
    await tap(find.text('pin-only').first);
    expect(rows(), ['项目 · pin-only', ...orig]);
    await tap(find.byTooltip('取消置顶 · pin-only'));
    expect(rows(), orig);
    await tap(find.byTooltip('置顶 · tasks-only'));
    expect(rows().first, '项目 · tasks-only');
    await tap(find.byTooltip('取消置顶 · tasks-only'));
    expect(rows(), orig);
    await tap(find.text('# 发布验证'));
    expect(find.text('发布验证'), findsWidgets);
    expect(pins, isEmpty);
    await teardown(tester);
  });

  testWidgets('任务会话的草稿和最终回复都渲染 Markdown，提问保留原文', (tester) async {
    tester.view.physicalSize = const Size(390, 844);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final b = FakeBackend()..seedLead();
    b.lead!['board'] = boardWith([
      {'id': 't1', 'title': title, 'status': 'run', 'phase': 'work'},
    ]);
    b.leadItems.add({'type': 'user', 'id': 'q', 'taskId': 't1', 'text': '列出 **重点**'});
    b.lead!['chatTurns'] = [{'id': 'q', 'phase': 'reply', 'draft': '**正在检查'}];
    await pumpApp(tester, b);
    await workspacePage(tester, '任务');
    await tester.tap(find.text(title).first);
    await settle(tester);
    Finder inTalk(String text) => find.descendant(
      of: find.byKey(const ValueKey('taskTalk')),
      matching: find.text(text, findRichText: true),
    );
    expect(inTalk('列出 **重点**'), findsOneWidget);
    expect(inTalk('正在检查'), findsOneWidget);
    b.lead!['chatTurns'] = [];
    b.leadItems.add({'type': 'lead', 'id': 'a', 'taskId': 't1', 'requestId': 'q',
      'text': '**1. 审批卡快超时前提醒**\n\n- 检查 `timeout`'});
    b.changed();
    await settle(tester);
    expect(inTalk('1. 审批卡快超时前提醒'), findsOneWidget);
    expect(inTalk('检查 timeout'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('阅读任务历史时持续刷新保留展开的依据，另一任务从顶部打开', (tester) async {
    tester.view.physicalSize = const Size(390, 844);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final b = FakeBackend()..seedLead();
    final history = [
      for (int i = 0; i < 44; i++)
        {'at': DateTime.utc(2026, 12, 13, 10, i).toIso8601String(), 'text': '检查记录 $i', 'evidence': '日志 $i'},
    ];
    b.lead!['board'] = boardWith([
      for (final id in ['甲', '乙'])
        {'id': id, 'title': '长任务$id', 'status': 'run', 'phase': 'work', 'history': history},
    ]);
    await pumpApp(tester, b);
    await workspacePage(tester,'任务');
    await tester.tap(find.text('长任务甲').first);
    await settle(tester);
    expect(find.text('检查记录 0'),findsNothing);
    await tester.tap(find.byKey(const ValueKey('taskProcess')));
    await settle(tester);
    final note = find.text('检查记录 21');
    final scroll = find.descendant(of: find.byKey(const ValueKey('甲')), matching: find.byType(Scrollable)).first;
    await tester.scrollUntilVisible(note, 355, scrollable: scroll);
    await Scrollable.ensureVisible(tester.element(note), alignment: 0.45);
    await settle(tester, 2);
    await tester.tap(note);
    await settle(tester, 3);
    expect(find.text('日志 21'), findsOneWidget);
    final top = tester.getTopLeft(note).dy;
    for (int i = 1; i <= 6; i++) {
      history.firstWhere((e) => e['text'] == '检查记录 21')['evidence'] = '最新依据 $i';
      if (i == 4) history.insert(0, {'at': 'new', 'text': '新增进度'});
      b.changed();
      await settle(tester, 3);
      expect(tester.getTopLeft(note).dy, closeTo(top, 1));
      expect(find.text('最新依据 $i'), findsOneWidget);
    }
    tester.state<ScrollableState>(scroll).position.jumpTo(0);
    await settle(tester, 2);
    await tester.tap(find.byTooltip('返回列表'));
    await settle(tester, 2);
    await tester.tap(find.text('长任务乙').first);
    await settle(tester, 2);
    expect(find.byTooltip('返回列表').hitTestable(), findsOneWidget);
    expect(find.text('长任务乙').hitTestable(), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('自建频道自动找回关联项目的历史，切回全部后恢复全局分页', (tester) async {
    final b = FakeBackend()..seedLead();
    b.lead!['board'] = boardWith([])..['channels']=[
      {'id':'custom','name':'版本发布','projects':['app']},
    ];
    b.leadItems..clear()..add({'type':'user','id':'latest','text':'另一个频道','channel':'other','projectId':'app'});
    b.leadOlder.addAll([
      {'type':'user','id':'old','text':'项目进展记录','projectId':'app'},
      {'type':'user','id':'old2','text':'无关的历史','projectId':'other'},
    ]);
    await pumpApp(tester,b);
    for(final target in [find.byTooltip('领航'), find.text('全部'), find.text('# 版本发布')]){
      await tester.tap(target);
      await settle(tester);
    }
    expect(b.queries.where((u)=>u.path.endsWith('/lead/earlier')).single.queryParameters['channel'],'custom');
    expect(find.text('项目进展记录'),findsOneWidget);
    expect(find.text('无关的历史'),findsNothing);
    expect(find.text('另一个频道'),findsNothing);
    await tester.tap(find.text('版本发布').first);
    await settle(tester);
    await tester.tap(find.text('全部'));
    await settle(tester);
    expect(find.text('看更早的记录（还有 2 条）'),findsOneWidget);
    expect(find.text('另一个频道'),findsOneWidget);
    await teardown(tester);
  });

  testWidgets('任务首页按状态分组，搜索和折叠不改变任务，频道草稿互不覆盖', (tester) async {
    tester.view.physicalSize = const Size(390, 844);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final b = FakeBackend()..seedLead();
    b.lead!['board'] = boardWith([
      for (final (i, item) in [
        ('wait','双端发布回归','手机端缺少真机，等你选测试设备'),
        ('wait','修复切换对话后草稿丢失','复审通过，等你收下 3 个文件'),
        ('run','整理 0.7.0 更新说明','已整理 18 条提交，正在核对改动'),
        ('run','排查冷启动耗时','已定位到模型加载，正在复测'),
        ('suggested','整理反馈改进清单','本周有 3 个问题被反复提到'),
      ].indexed)
        {'id':'t$i','channel':'project:app','status':item.$1,'title':item.$2,'line':item.$3},
    ]);
    await pumpApp(tester,b);
    await workspacePage(tester,'任务');
    expect(find.byKey(const ValueKey('taskListTitle')),findsOneWidget);
    expect(find.text('进行中 4'),findsOneWidget);
    await tester.tap(find.text('等你  2'));
    await settle(tester);
    expect(find.text('双端发布回归'),findsNothing);
    await tester.tap(find.text('等你  2'));
    await tester.tap(find.byTooltip('搜索任务'));
    await settle(tester);
    await tester.enterText(find.byType(EditableText).first,'回归');
    await settle(tester);
    expect(find.text('双端发布回归'),findsOneWidget);
    expect(find.text('排查冷启动耗时'),findsNothing);
    await tester.tap(find.byTooltip('搜索任务'));
    await settle(tester);
    expect(find.text('写下一件事…'), findsNothing);
    await tester.tap(find.byTooltip('新任务'));
    await settle(tester);
    await tester.enterText(find.byType(EditableText).last,'全局草稿');
    tester.view.viewInsets = const FakeViewPadding(bottom:310);
    await settle(tester);
    expect(find.text('交给领航').hitTestable(),findsOneWidget);
    tester.view.resetViewInsets();
    await tester.tap(find.text('全部'));
    await settle(tester);
    await tester.tap(find.text('项目 · app'));
    await settle(tester);
    expect(find.text('全局草稿'),findsNothing);
    await tester.tap(find.byKey(const ValueKey('channelPicker')));
    await settle(tester);
    await tester.tap(find.text('全部').last);
    await settle(tester);
    expect(find.text('全局草稿'),findsOneWidget);
    expect(b.requests.where((e)=>e['path']=='lead/board'),isEmpty);
    await teardown(tester);
  });

  for (final narrow in [false, true]) {
    testWidgets('领航任务从创建、启动到验收、暂停和交接 ${narrow ? "340" : "390"}', (
      tester,
    ) async {
      tester.view.physicalSize = narrow
          ? const Size(340, 720)
          : const Size(390, 844);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      final b = FakeBackend()..seedLead();
      final tasks = <Map<String, dynamic>>[];
      b.lead!['board'] = boardWith(tasks);
      final first = <String, dynamic>{
        'id': 'c1',
        'project': 'app',
        'account': 'alice',
        'name': '登录回归',
        'running': true,
        'part': {
          'steps': ['检查授权'],
          'check': '用例通过',
          'environment': {'branch':'cf/login'},
        },
      };
      final check = {'verdict': 'ready', 'summary': '检查通过', 'evidence': proof};
      final requests = <Map<String, dynamic>>[];
      b.boardAction = (body) {
        requests.add(body);
        switch (body['action']) {
          case 'create':
            tasks.add({
              'id': 't1',
              'title': body['goal'],
              'channel': body['channel'],
              'status': 'later',
              'budget': 12, 'rounds': 5, 'cost': r'$0.42',
            });
          case 'start':
            tasks.single.addAll({
              'status': 'run',
              'workers': [first],
            });
          case 'pause':
            tasks.single['paused'] = body['paused'];
          case 'budget':
            tasks.single['budget'] = body['budget'];
          case 'verify':
            tasks.single.addAll({'assessment': {...check, 'evidence': '整体核对完成'}, 'summary': '整体核对完成', 'status': 'wait', 'phase': 'accept', 'label': '待验收',
              'guide': '成果在下面。看过没问题就确认完成。', 'canVerify': false, 'canFinish': true});
          case 'handoff':
            tasks.single.addAll({
              'workers': [
                {...first, 'previous': true, 'canHandoff': false},
                {
                  'id': 'c2',
                  'project': 'app',
                  'account': body['account'],
                  'name': '接手回归',
                  'running': true,
                },
              ],
              'status': 'run', 'phase': 'work', 'label': '正在做', 'summary': '',
              'assessment': null,
              'canVerify': false,
            });
        }
        return 't1';
      };
      Future<void> tap(Finder label) async {
        if (label.hitTestable().evaluate().isEmpty) {
          await tester.ensureVisible(label);
          await settle(tester, 3);
        }
        await tester.tap(label.hitTestable());
        await settle(tester);
      }

      await pumpApp(tester, b);
      await workspacePage(tester,'任务');
      await tap(find.text('全部'));
      await tap(find.text('项目 · app'));
      await tap(find.byTooltip('新任务'));
      expect(find.text('写下一件事…'), findsOneWidget);
      await tester.enterText(find.byType(EditableText).last, title);
      await tap(find.text(narrow ? '交给领航' : '先记下'));
      if (!narrow) {
        expect(requests.single, {
          'action': 'create',
          'channel': 'project:app',
          'goal': title,
        });
        await tap(find.text('交给领航'));
      }
      expect(requests.last, {'action': 'start', 'id': 't1', 'project': 'app'});
      final shots = Platform.environment['CF_NAV_SHOTS'] ?? '';
      if (!narrow && shots.isNotEmpty) await screenshot(tester,'$shots/new-mobile-run.png');
      // 过程, folded into one line: what it cost so far, then its conversations and budget when opened.
      expect(find.textContaining(r'推进了 5 轮 · 花费 $0.42'), findsOneWidget);
      await tap(find.text('执行对话'));
      await tap(find.text('分工与操作'));
      expect(find.text('验收要求 · 用例通过'), findsOneWidget);
      expect(find.text('独立分支 · cf/login'), findsOneWidget);
      expect(find.text('交接到新对话'), findsNothing);
      await tap(find.text('管理'));
      // The budget is changed in place: what is typed survives a refresh until it is saved.
      await tester.scrollUntilVisible(find.text('预算 5 / 12 轮'), 200,
          scrollable: find.descendant(of: find.byKey(const ValueKey('t1')), matching: find.byType(Scrollable)).first);
      await settle(tester);
      await tap(find.text('改预算'));
      await tester.enterText(find.byKey(const ValueKey('taskBudget')), '30');
      b.changed();
      await settle(tester);
      expect(find.text('30'), findsOneWidget);
      await tap(find.text('保存'));
      expect(requests.last, {'action': 'budget', 'id': 't1', 'budget': 30});
      expect(find.text('预算 5 / 30 轮'), findsOneWidget);
      tasks.single.addAll({'rounds': 30, 'spent': true});
      b.changed();
      await settle(tester);
      expect(find.text('预算 30 / 30 轮，用完了'), findsOneWidget);
      // What the user does by hand is in 「⋯」.
      await tester.scrollUntilVisible(find.byTooltip('手工操作'), -300,
          scrollable: find.descendant(of: find.byKey(const ValueKey('t1')), matching: find.byType(Scrollable)).first);
      await settle(tester);
      await tap(find.byTooltip('手工操作'));
      await tap(find.text('暂停自动推进（正在跑的对话照常做完）'));
      expect(requests.last, {'action': 'pause', 'id': 't1', 'paused': true});
      expect(find.text('自动推进已暂停'), findsOneWidget);
      await tap(find.byTooltip('手工操作'));
      await tap(find.text('恢复自动推进'));
      expect(requests.last, {'action': 'pause', 'id': 't1', 'paused': false});
      // Handed back, the check found no result: it stands still and says so; 再核对一次 is on its 下一步.
      first.addAll({'running': false, 'state':'review', 'canHandoff': true, 'assessment': check});
      tasks.single.addAll({'status': 'held', 'phase': 'held', 'label': '停着', 'guide': '上次核对没做成。可以在最下面说一句让它接着做，或在右上角「⋯」里自己收掉。', 'canVerify': true});
      b.changed();
      await settle(tester);
      await workspacePage(tester,'领航');
      expect(find.textContaining('领航简报'),findsNothing);
      await workspacePage(tester,'任务');
      await tap(find.text(title).first);
      expect(find.textContaining('上次核对没做成'), findsOneWidget);
      if (!narrow && shots.isNotEmpty) await screenshot(tester,'$shots/new-mobile-held.png');
      await tap(find.text('再核对一次'));
      expect(find.text('整体核对完成'), findsOneWidget);
      expect(find.text('确认完成'), findsOneWidget);
      if (!narrow && shots.isNotEmpty) await screenshot(tester,'$shots/new-mobile-accept.png');
      await tap(find.text('执行对话'));
      await tap(find.text('分工与操作'));
      for (final confirm in [false, true]) {
        await tap(find.text('交接到新对话'));
        await tap(find.text('bob'));
        expect(find.text('交接给 bob？'), findsOneWidget);
        await tap(find.text(confirm ? '确认交接' : '取消'));
        if (!confirm) expect(requests.last['action'], 'verify');
      }
      expect(requests.map((e) => e['action']), [
        'create',
        'start',
        'budget',
        'pause',
        'pause',
        'verify',
        'handoff',
      ]);
      expect(requests.last, {
        'action': 'handoff',
        'id': 't1',
        'conversation': 'c1',
        'account': 'bob',
      });
      expect(find.text('app · bob'), findsOneWidget);
      expect(find.textContaining('app · alice'), findsOneWidget);
      expect(find.text('已交接'), findsOneWidget);
      expect(find.text('整体核对完成'), findsNothing);
      await teardown(tester);
    });
  }
  for (final delegate in [false, true]) {
    testWidgets('普通对话明确选择是否委托 · $delegate', (tester) async {
      final b = FakeBackend();
      final chat = b.seedLead()['login']!;
      final tasks = <Map<String, dynamic>>[];
      b.lead!['board'] = boardWith(tasks);
      final requests = <Map<String, dynamic>>[];
      b.boardAction = (body) {
        requests.add(body);
        tasks.add({
          'id':'t1','title':title,'status':'wait',
          'workers':[{'id':chat['id'],'name':'登录检查','delegated':delegate}],
        });
        return 't1';
      };
      await pumpApp(tester,b);
      for (final item in [find.text('修登录页'),find.byTooltip('对话选项'),find.text('交给领航'),find.text('转为新任务')]) {
        await tester.tap(item);
        await settle(tester);
      }
      expect(requests,isEmpty);
      await tester.tap(find.text(delegate ? '交给领航跟到交付' : '仅关联，不自动回复'));
      await settle(tester);
      expect(requests.single['action'],'convert');
      expect(requests.single['conversation'],chat['id']);
      expect(requests.single['delegate'],delegate);
      await tester.tap(find.text('执行对话'));
      await settle(tester);
      if(!delegate) {
        await tester.ensureVisible(find.text('分工与操作'));
        await settle(tester);
        await tester.tap(find.text('分工与操作'));
        await settle(tester);
        await tester.ensureVisible(find.text('交给领航跟进'));
        await settle(tester);
      }
      expect(find.text('交给领航跟进'),delegate ? findsNothing : findsOneWidget);
      await teardown(tester);
    });
  }

  testWidgets('从已有普通对话和核对消息查看同一任务，不重新关联或开工', (tester) async {
    final b = FakeBackend();
    final chat = b.seedLead()['login']!;
    chat['taskTitle'] = title;
    b.lead!['board'] = boardWith([
      {
        'id': 't1', 'title': title, 'status': 'wait', 'phase': 'accept', 'summary': proof,
        'workers': [{'id': chat['id'], 'name': '登录检查', 'result': proof}],
      },
    ]);
    b.leadItems.add({
      'type': 'lead', 'id': 'review', 'taskId': 't1', 'text': '已检查登录，请查看依据。',
    });
    await pumpApp(tester, b);
    await tester.tap(find.text('修登录页'));
    await settle(tester);
    await tester.tap(find.byTooltip('对话选项'));
    await settle(tester);
    await tester.tap(find.text('查看任务'));
    await settle(tester);
    expect(find.text(proof), findsOneWidget);
    await workspacePage(tester,'领航');
    await tester.tap(find.byKey(const ValueKey('ticket:t1')));
    await settle(tester);
    expect(find.text(proof), findsOneWidget);
    expect(b.requests.where((e) => e['path'] == 'lead/board'), isEmpty);
    await teardown(tester);
  });

  testWidgets('后台核对通知去重，点开查看指定任务和当时依据', (tester) async {
    final backend = FakeBackend()..seedLead();
    final notifier = FakeNotifier();
    backend.lead!['board'] = boardWith([
      {'id': 'other', 'status': 'wait', 'title': '另一个任务'},
      {
        'id': 't1',
        'status': 'wait',
        'title': title,
        'history': [
          {'text': '核对 · 通过', 'evidence': proof},
        ],
      },
    ]);
    await pumpApp(tester, backend, notifier: notifier);
    await lifecycle(tester, background);
    await settle(tester, 3);
    backend.taskNotices.add({
      'id': 't1',
      'version': 'v1',
      'verdict': 'ready',
      'title': title,
    });
    backend.changed();
    await settle(tester);
    backend.changed();
    await settle(tester);
    expect(notifier.shown.single.title, '领航 · 等你验收');
    await lifecycle(tester, foreground);
    notifier.tap(notifier.shown.single.payload);
    await settle(tester);
    expect(find.text(title), findsOneWidget);
    expect(find.text('另一个任务'), findsNothing);
    await tester.tap(find.byKey(const ValueKey('taskProcess')));
    await settle(tester);
    await tester.tap(find.text('依据'));
    await settle(tester);
    expect(find.text(proof), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('任务详情在管理页展示累计 Token 用量分项，并明确区分未知/部分缺失', (tester) async {
    final backend = FakeBackend()..seedLead();
    final task = <String, dynamic>{
      'id': 't-usage',
      'status': 'run',
      'title': 'Token 监控任务',
      'budget': 12,
      'rounds': 3,
      'cost': r'$0.42',
      'usage': {
        'status': 'complete',
        'total': 70000,
        'input': 12000,
        'output': 3000,
        'cacheRead': 50000,
        'cacheWrite': 5000,
        'runs': 3,
        'requests': 6,
        'missingRuns': 0,
        'partialRuns': 0,
        'text': '7 万 token',
        'detail': '输入 1.2 万 · 输出 3000 · 缓存读 5 万 · 缓存写 5000',
      },
    };
    backend.lead!['board'] = boardWith([task]);
    await pumpApp(tester, backend);
    await workspacePage(tester, '任务');
    await tester.tap(find.text('Token 监控任务').first);
    await settle(tester);
    expect(find.textContaining(r'推进了 3 轮 · 花费 $0.42 · 用量 7 万 token'), findsOneWidget);

    await tester.tap(find.text('管理'));
    await settle(tester);
    expect(find.textContaining('用量 7 万 token'), findsOneWidget);
    expect(find.byKey(const ValueKey('taskUsageDetail')), findsOneWidget);
    expect(find.text('输入 1.2 万 · 输出 3000 · 缓存读 5 万 · 缓存写 5000'), findsOneWidget);

    // Switch to missing usage: shows 用量未知, never 0 token
    task['cost'] = '';
    task['usage'] = {
      'status': 'missing',
      'total': null,
      'input': null,
      'output': null,
      'cacheRead': null,
      'cacheWrite': null,
      'runs': 2,
      'requests': 2,
      'missingRuns': 2,
      'partialRuns': 0,
      'text': '用量未知',
      'detail': '上游未返回 token 用量',
    };
    backend.changed();
    await settle(tester);
    expect(find.textContaining('推进了 3 轮 · 用量未知'), findsOneWidget);
    expect(find.text('上游未返回 token 用量'), findsOneWidget);

    // Switch to partial usage
    task['usage'] = {
      'status': 'partial',
      'total': 1200,
      'input': 1000,
      'output': 200,
      'cacheRead': 0,
      'cacheWrite': 0,
      'runs': 2,
      'requests': 3,
      'missingRuns': 1,
      'partialRuns': 0,
      'text': '已记录 1200 token（1 次缺失）',
      'detail': '输入 1000 · 输出 200 · 缓存 0（部分上报缺失）',
    };
    backend.changed();
    await settle(tester);
    expect(find.textContaining('用量 已记录 1200 token（1 次缺失）'), findsOneWidget);
    expect(find.text('输入 1000 · 输出 200 · 缓存 0（部分上报缺失）'), findsOneWidget);
    await teardown(tester);
  });
}
