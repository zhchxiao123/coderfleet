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
  testWidgets('已完成任务只在历史显示旧验收记录，按用途打开文件', (tester) async {
    tester.view.physicalSize = const Size(390, 844);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final b = FakeBackend()..seedLead();
    b.sentFiles['sidebar.html'] = '<p>Sidebar demo</p>'.codeUnits;
    const original = 'CoderFleet 双端侧边栏可点击原型';
    const stale = '当时文件打不开，未能逐项核对。';
    final files = ['sidebar.html', 'desktop-chat.png', 'desktop-review.png', 'mobile-chat.png', 'mobile-review.png'];
    final t = <String,dynamic>{
      'id':'d1','title':'app','channel':'project:app','status':'done','summary':stale,
      'updated': '2026-12-14T00:25:00Z',
      'assessment': {'verdict':'blocked','summary':stale},
      'workers':[{
        'id':'w','name':original,'state':'review','project':'app','account':'alice','part':{'steps':['制作原型']},
        'files':files, 'fileTurns':{for(final f in files.take(4)) f:'turn1'},
        'assessment':{'verdict':'blocked','summary':stale},
      }],
      'history':[
        {'text':'你确认完成','at':'2026-12-14T00:25:00Z'},
        {'text':stale,'at':'2026-12-13T23:48:00Z'},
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
    expect(find.text('待确认'), findsNothing);
    expect(find.text('交付清单列有 1 份交互原型、2 张桌面截图、2 张手机截图。'), findsOneWidget);
    expect(find.text(stale), findsNothing);
    expect(find.text('查看原型文件').hitTestable(), findsOneWidget);
    expect(find.text('手机截图'), findsOneWidget);
    expect(find.text('桌面截图'), findsOneWidget);
    final shots = Platform.environment['CF_NAV_SHOTS'] ?? '';
    if (shots.isNotEmpty) await screenshot(tester,'$shots/new-mobile-done.png');
    await tap('查看原型文件');
    expect(find.textContaining('这是网页的源码'), findsOneWidget);
    expect(b.queries.any((q) => q.path.endsWith('/turns/turn1/files') && q.queryParameters['preview']=='1'),isTrue);
    if (shots.isNotEmpty) await screenshot(tester,'$shots/new-mobile-preview.png');
    await tester.pageBack();
    await settle(tester);
    await tap('手机截图');
    await tap('mobile-review.png');
    expect(find.textContaining('缺少文件来源'),findsOneWidget);
    if (shots.isNotEmpty) await screenshot(tester,'$shots/new-mobile-missing.png');
    await tester.pump(const Duration(seconds: 6));
    await settle(tester);
    await tap('手机截图');
    await tap('历史记录');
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
      'id':'t1','title':title,'channel':'project:app','status':'wait','ready':true,
      'summary':'已核对，等你验收',
      'workers':[
        {'id':worker['id'],'name':'修登录页','project':'app','part':{'check':'检查授权跳转'},
          'state':'review','result':'授权跳转和会话恢复正常。',
          'assessment':{'verdict':'ready','summary':'登录检查通过','evidence':proof}},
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
    expect(find.text('查看任务'),findsOneWidget);
    await capture('phone-lead');
    await tester.tap(find.byTooltip('打开侧栏'));
    await settle(tester);
    await capture('phone-drawer');
    await tester.tap(find.byTooltip('收起侧栏'));
    await settle(tester);
    await tester.tap(find.text('查看任务'));
    await settle(tester);
    expect(find.text('待验收'), findsWidgets);
    await capture('new-mobile-review');
    await tester.scrollUntilVisible(find.text('修登录页'), 200, scrollable:find.descendant(of:find.byKey(const ValueKey('t1')),matching:find.byType(Scrollable)).first);
    await tester.tap(find.text('修登录页'));
    await settle(tester);
    expect(find.text('领航派发 · $title'), findsOneWidget);
    expect(find.text('已交回 · 任务待验收'), findsOneWidget);
    await capture('phone-worker');
    await tester.tap(find.text('查看任务 ›'));
    await settle(tester);
    await tester.tap(find.text('开始验收'));
    await settle(tester);
    expect(find.text(proof),findsOneWidget);
    expect(find.textContaining('等你验收后确认完成'), findsOneWidget);
    await capture('phone-results');
    expect(b.requests.where((r)=>r['path']=='lead/board'),isEmpty);
    final actions = <Map<String, dynamic>>[];
    b.boardAction = (body) {
      actions.add(body);
      tasks.single.addAll({'status':'done','ready':false});
      return 't1';
    };
    await tester.tap(find.text('确认完成'));
    await settle(tester);
    expect(actions, [{'action':'done', 'id':'t1'}]);
    expect(find.text('已完成'), findsOneWidget);
    await workspacePage(tester, '对话');
    await tester.tap(find.text('领航派发'));
    await settle(tester);
    expect(find.text('领航派发 · $title'), findsOneWidget);
    await tester.tap(find.text('我发起的'));
    await settle(tester);
    expect(find.text('领航派发 · $title'), findsNothing);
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
    await tap(find.byTooltip('领航'));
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
        {'id': id, 'title': '长任务$id', 'status': 'run', 'history': history},
    ]);
    await pumpApp(tester, b);
    await workspacePage(tester,'任务');
    await tester.tap(find.text('长任务甲').first);
    await settle(tester);
    expect(find.text('检查记录 0'),findsNothing);
    await tester.tap(find.text('历史记录'));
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
        {'id':'t$i','channel':'project:app','status':item.$1,'title':item.$2,'summary':item.$3},
    ]);
    await pumpApp(tester,b);
    await workspacePage(tester,'任务');
    expect(find.text('我的任务'),findsOneWidget);
    expect(find.text('当前 5'),findsOneWidget);
    await tester.tap(find.text('等你决定  2'));
    await settle(tester);
    expect(find.text('双端发布回归'),findsNothing);
    await tester.tap(find.text('等你决定  2'));
    await tester.tap(find.byTooltip('搜索任务'));
    await settle(tester);
    await tester.enterText(find.byType(EditableText).first,'回归');
    await settle(tester);
    expect(find.text('双端发布回归'),findsOneWidget);
    expect(find.text('排查冷启动耗时'),findsNothing);
    await tester.tap(find.byTooltip('搜索任务'));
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
            tasks.single['assessment'] = {...check, 'evidence': '整体核对完成'};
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
              'status': 'run',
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
      await tap(find.text('分工与操作'));
      expect(find.text('验收要求 · 用例通过'), findsOneWidget);
      expect(find.text('独立分支 · cf/login'), findsOneWidget);
      expect(find.text('交接到新对话'), findsNothing);
      // The task's budget in a line: rounds used of those it has, and what it cost; changed from the task's menu.
      expect(find.text(r'已自动推进 5 / 12 轮 · 花了 $0.42'), findsOneWidget);
      await tap(find.byTooltip('任务操作'));
      await tap(find.text('改预算'));
      expect(find.textContaining('已用 5 轮'), findsOneWidget);
      await tester.enterText(find.byType(EditableText).last, '30');
      await tap(find.text('保存'));
      expect(requests.last, {'action': 'budget', 'id': 't1', 'budget': 30});
      expect(find.text(r'已自动推进 5 / 30 轮 · 花了 $0.42'), findsOneWidget);
      tasks.single.addAll({'rounds': 30, 'spent': true});
      b.changed();
      await settle(tester);
      expect(find.text(r'已自动推进 30 / 30 轮，用完了，等你说要不要继续 · 花了 $0.42'), findsOneWidget);
      await tap(find.text('暂停自动推进'));
      expect(requests.last, {'action': 'pause', 'id': 't1', 'paused': true});
      expect(find.text('当前执行继续，自动回复、审批和后续推进已暂停'), findsOneWidget);
      await tap(find.text('恢复自动推进'));
      expect(requests.last, {'action': 'pause', 'id': 't1', 'paused': false});
      first.addAll({'running': false, 'state':'review', 'canHandoff': true, 'assessment': check});
      tasks.single.addAll({'status': 'wait', 'canVerify': true});
      b.changed();
      await settle(tester);
      await workspacePage(tester,'领航');
      expect(find.textContaining('领航简报'),findsNothing);
      await workspacePage(tester,'任务');
      await tap(find.text(title).first);
      expect(find.text('执行对话已交回结果。'), findsOneWidget);
      if (!narrow && shots.isNotEmpty) await screenshot(tester,'$shots/new-mobile-decision.png');
      await tap(find.text('查看成果'));
      expect(find.text(proof), findsOneWidget);
      await tap(find.text('返回任务'));
      await tap(find.text('核对整体结果'));
      await tap(find.text('查看成果'));
      expect(find.text('整体核对完成'), findsOneWidget);
      await tap(find.text('返回任务'));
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
      if(!delegate) {
        await tester.tap(find.text('分工与操作'));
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
        'id': 't1', 'title': title, 'status': 'wait',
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
    await tester.tap(find.text('查看任务'));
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
    await tester.tap(find.text('历史记录'));
    await settle(tester);
    await tester.tap(find.text('查看当时的依据'));
    await settle(tester);
    expect(find.text(proof), findsOneWidget);
    await teardown(tester);
  });
}
