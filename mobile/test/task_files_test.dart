// 任务: files of 目标 and 验收标准 — shown under their part, added and removed in the editor, saved to the right part,
// and a failed or unfinished upload never read as saved.
import 'dart:async';
import 'dart:convert';
import 'dart:io' show Platform;

import 'package:coderfleet_mobile/src/backend.dart';
import 'package:coderfleet_mobile/src/taskboard.dart';
import 'package:coderfleet_mobile/src/ui/attachments.dart';
import 'package:coderfleet_mobile/src/ui/file_view.dart' show FileView;
import 'package:coderfleet_mobile/src/ui/tasks_screen.dart';
import 'package:coderfleet_mobile/src/ui/theme.dart';
import 'package:coderfleet_mobile/src/ui/turn_view.dart';
import 'package:flutter/foundation.dart';
// ignore: deprecated_member_use
import 'package:flutter/material.dart' hide Thumb;
import 'package:flutter_test/flutter_test.dart';

import 'fake_backend.dart';
import 'test_app.dart';

void main() {
  test('a task parses its files per part; an older one has none', () {
    final older = Task.fromJson({'id': 'a', 'title': 't', 'status': 'doing', 'goal': '- [ ] 不是勾选', 'standard': '- [ ] a'});
    expect([older.goalFiles, older.standardFiles], [isEmpty, isEmpty]);
    final task = Task.fromJson({'id': 'a', 'title': 't', 'status': 'doing', 'goal': '', 'standard': '',
      'goalFiles': ['/taskboard/uploads/0123456789abcdef-a.md', '/workspace/x', 3], 'standardFiles': ['/taskboard/uploads/1123456789abcdef-b.png']});
    expect(task.goalFiles, ['/taskboard/uploads/0123456789abcdef-a.md']);
    expect(task.standardFiles, ['/taskboard/uploads/1123456789abcdef-b.png']);
  });

  testWidgets('files of 目标 and 验收标准: shown, removed, added, a failed upload dropped, saved per part; a missing or unfinished one keeps the sheet open', (tester) async {
    tester.view.physicalSize = const Size(1000, 3200);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await loadFonts();
    final backend = FakeBackend()..seedTasks();
    const spec = '/taskboard/uploads/00000000aaaaa1b2-spec.md', shot = '/taskboard/uploads/00000000bbbba1b2-shot.png';
    backend.uploads[spec] = base64Encode(utf8.encode('# 说明'));
    backend.uploads[shot] = tinyPng;
    final task = backend.addTask('带附件的任务', goal: '照说明改', standard: '- [ ] 桌面端\n- [ ] 手机端')..['goalFiles'] = [spec]..['standardFiles'] = [shot];
    final client = BackendClient(Profile(id: 'p1', name: '本机', token: backend.token, addresses: [profile.address]), client: backend.client);
    var picked = <PickedFile>[];
    Future<List<PickedFile>> source(BuildContext context, AttachFrom from) async => picked;
    await tester.pumpWidget(RepaintBoundary(key: appKey, child: MaterialApp(theme: buildTheme(Brightness.light, fontFamily: 'Roboto', fontFamilyFallback: const ['NotoCJK']),
        home: TasksScreen(client: client, attachmentSource: source))));
    // TASK_SHOTS=<dir>: pictures of the detail and of the editor (for looking at, not compared).
    final shots = Platform.environment['TASK_SHOTS'];
    await settle(tester, 4);
    await tester.tap(find.text('带附件的任务'));
    await settle(tester, 4);
    final goalFiles = find.byKey(const ValueKey('files:goal')), standardFiles = find.byKey(const ValueKey('files:standard'));
    expect(find.descendant(of: goalFiles, matching: find.text('spec.md')), findsOneWidget);
    expect(find.descendant(of: standardFiles, matching: find.byType(Thumb)), findsOneWidget);
    expect(find.byKey(const ValueKey('check:1')), findsOneWidget, reason: 'the checklist is as it was');
    if (shots != null) await screenshot(tester, '$shots/task-files-detail.png');
    // A document opens as a preview, read from the task board's uploads.
    await tester.tap(find.descendant(of: goalFiles, matching: find.text('spec.md')));
    await settle(tester, 3);
    expect(backend.queries.any((url) => url.path.endsWith('taskboard/uploads/00000000aaaaa1b2-spec.md') && url.queryParameters['preview'] == '1'), isTrue);
    expect(find.byType(FileView), findsOneWidget);
    Navigator.of(tester.element(find.byType(FileView))).pop();
    await settle(tester, 4);
    expect(find.byType(FileView), findsNothing);
    expect(find.byType(TaskScreen), findsOneWidget);
    // Ticking still sends the right line.
    await tester.tap(find.descendant(of: find.byKey(const ValueKey('check:1')), matching: find.byIcon(Icons.radio_button_unchecked)));
    await settle(tester, 3);
    expect(backend.requests.where((item) => item['path'] == 'taskboard/${task['id']}/check').single['body'], {'index': 1, 'done': true});

    // 目标: the saved file is in the editor; it is removed, two are added and one of them fails to upload.
    await tester.tap(find.text('编辑').first);
    await settle(tester, 3);
    final row = find.byType(AttachmentRow);
    expect(find.descendant(of: row, matching: find.text('spec.md')), findsOneWidget);
    await tester.tap(find.descendant(of: row, matching: find.byIcon(Icons.close)));
    await settle(tester, 2);
    picked = [pickedBytes('new.txt', Uint8List.fromList(utf8.encode('新的'))), pickedBytes('bad.txt', Uint8List.fromList(utf8.encode('坏的')))];
    await tester.tap(find.text('添加附件'));
    await settle(tester, 2);
    await tester.tap(find.text('选择文件'));
    await settle(tester, 4);
    expect(find.descendant(of: row, matching: find.text('new.txt')), findsOneWidget);
    expect(find.descendant(of: row, matching: find.text('bad.txt')), findsNothing, reason: 'a failed upload is taken out again');
    expect(find.textContaining('上传失败'), findsOneWidget);
    if (shots != null) await screenshot(tester, '$shots/task-files-editor.png');
    await tester.tap(find.text('保存'));
    await settle(tester, 4);
    final puts = backend.requests.where((item) => item['method'] == 'PUT' && item['path'] == 'taskboard/${task['id']}').toList();
    expect(puts.single['body'], {'goalFiles': [backend.uploads.keys.firstWhere((key) => key.endsWith('-new.txt'))]}, reason: 'only the files changed: no text sent');
    expect(find.byType(AttachmentRow), findsNothing, reason: 'saved: the sheet closed');
    expect(find.descendant(of: goalFiles, matching: find.text('new.txt')), findsOneWidget);
    expect(find.descendant(of: goalFiles, matching: find.text('spec.md')), findsNothing);
    expect(find.descendant(of: standardFiles, matching: find.byType(Thumb)), findsOneWidget, reason: '验收标准 keeps its own');

    // 验收标准: a file still uploading is not saved; one the backend no longer has keeps the sheet open with the reason.
    await tester.tap(find.text('编辑').at(1));
    await settle(tester, 3);
    await tester.enterText(find.byType(TextField).first, '- [ ] 桌面端\n- [x] 手机端\n- [ ] 新的一条');
    backend.taskUploadGate = Completer<void>();
    picked = [pickedBytes('slow.txt', Uint8List.fromList(utf8.encode('慢')))];
    await tester.tap(find.text('添加附件'));
    await settle(tester, 2);
    await tester.tap(find.text('选择文件'));
    await settle(tester, 2);
    await tester.tap(find.text('保存'));
    await settle(tester, 2);
    expect(find.text('附件还在上传，传完再保存'), findsOneWidget);
    final before = backend.requests.where((item) => item['method'] == 'PUT').length;
    backend.taskUploadGate!.complete();
    backend.taskUploadGate = null;
    await settle(tester, 3);
    backend.uploads.removeWhere((key, _) => key.endsWith('-slow.txt'));
    await tester.tap(find.text('保存'));
    await settle(tester, 4);
    expect(tester.widget<Text>(find.byKey(const ValueKey('sheet-failure'))).data, startsWith('附件没保存：附件「slow.txt」没有传上去'));
    expect(find.byType(AttachmentRow), findsOneWidget, reason: 'the sheet stays open');
    final tried = backend.requests.where((item) => item['method'] == 'PUT').skip(before).toList();
    expect(tried.map((item) => (item['body'] as Map).keys.single), ['standardFiles'], reason: 'the text is not saved either');
    expect(backend.tasks!.firstWhere((item) => item['id'] == task['id'])['standard'], '- [ ] 桌面端\n- [x] 手机端');
    // Taken out again, the save goes through: files, then the text.
    await tester.tap(find.descendant(of: find.byType(AttachmentRow), matching: find.byIcon(Icons.close)).last);
    await settle(tester, 2);
    await tester.tap(find.text('保存'));
    await settle(tester, 4);
    expect(find.byType(AttachmentRow), findsNothing);
    expect(backend.tasks!.firstWhere((item) => item['id'] == task['id'])['standard'], '- [ ] 桌面端\n- [x] 手机端\n- [ ] 新的一条');
    expect(listEquals(backend.tasks!.firstWhere((item) => item['id'] == task['id'])['standardFiles'] as List, [shot]), isTrue);
    expect(find.byKey(const ValueKey('check:2')), findsOneWidget);

    // A task without files reads as before.
    await tester.pageBack();
    await settle(tester, 3);
    await tester.tap(find.text('写周报模板'));
    await settle(tester, 4);
    expect(find.byKey(const ValueKey('files:goal')), findsNothing);
    expect(find.text('还没写。点「编辑」随便写，也可以加附件。'), findsNWidgets(2));
    await teardown(tester);
  });
}
