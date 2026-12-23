import 'package:coderfleet_mobile/src/models.dart';
import 'package:coderfleet_mobile/src/ui/lead_memory.dart';
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  testWidgets('source, pending, history and the version used for a correction', (tester) async {
    final known = LeadKnowledge.fromJson({
      'rules': <String, dynamic>{},
      'memory': <String, dynamic>{},
      'memoryBase': 'first',
      'memoryDay': '2026-12-23',
      'memories': [
        {'id': '1', 'topic': 'day', 'scope': '所有项目', 'text': '周一', 'active': false, 'reason': '已替换'},
        {'id': '2', 'topic': 'day', 'scope': '所有项目', 'text': '周二', 'active': true, 'quote': '例会改到周二'},
        {'id': '3', 'topic': 'project', 'scope': '项目 app', 'text': '只读', 'active': true, 'locked': true},
      ],
    });
    final changes = <List<String?>>[];
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: SingleChildScrollView(
            child: LeadMemoryPanel(
              known: known,
              refs: const ['1'],
              pending: const [Text('新建议')],
              change: (row, action, base, text, until) async {
                changes.add([row.id, action, base, text, until]);
              },
            ),
          ),
        ),
      ),
    );
    expect(find.text('周一'), findsOneWidget);
    expect(find.text('只读'), findsNothing);
    Future<void> tap(String label) async {
      await tester.ensureVisible(find.text(label).first);
      await tester.tap(find.text(label).first);
      await tester.pumpAndSettle();
    }

    await tap('待确认 1');
    expect(find.text('新建议'), findsOneWidget);
    await tap('正在用 2');
    await tap('只读');
    expect(find.text('停用'), findsNothing);
    await tap('只读');
    await tap('周二');
    expect(find.textContaining('例会改到周二', findRichText: true), findsOneWidget);
    await tap('更正');
    await tester.enterText(find.byType(TextFormField).last, '周三');
    await tap('确认更正');
    expect(changes.single, ['2', 'edit', 'first', '周三', null]);
    await tap('历史 1');
    expect(find.text('周一'), findsOneWidget);
  });
  testWidgets(
    'existing chat appears with an empty original, consent is explicit and scope and source survive edits',
    (tester) async {
      final known = LeadKnowledge.fromJson({
        'memoryBase': 'old',
        'recall': {'stamp': '-1'},
      });
      final changes = <List<String?>>[];
      final calls = <String>[];
      const event = {
        'id': 'a',
        'text': '我习惯先看结论',
        'scope': '项目 app',
        'source': '用户原话',
        'day': '2026-12-23',
        'proof': 'hash',
        'canSave': true,
        'pending': true,
      };
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: SingleChildScrollView(
              child: LeadMemoryPanel(
                known: known,
                refs: null,
                pending: const [],
                load: (query, scope, offset) async {
                  calls.add(query);
                  return LeadRecallPage.fromJson({
                    'scopes': ['项目 app'],
                    'experiences': 1,
                    'candidates': 1,
                    'pending': [event],
                    'journal': [event],
                  });
                },
                review: (row, base, action, text, replace) async => changes.add(
                  [row.id, row.proof, base, action, text, replace],
                ),
                change: (_, _, _, _, _) async {},
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      Future<void> tap(String label) async {
        await tester.ensureVisible(find.text(label).first);
        await tester.tap(find.text(label).first);
        await tester.pumpAndSettle();
      }

      expect(find.text('我习惯先看结论'), findsOneWidget);
      await tap('近期经历 1');
      await tester.enterText(find.byType(TextFormField).first, '原话');
      await tester.pump(const Duration(milliseconds: 260));
      await tester.pumpAndSettle();
      expect(calls.last, '原话');
      await tap('我习惯先看结论');
      await tap('整理成记忆');
      expect(changes, isEmpty);
      expect(find.text('记到「项目 app」'), findsOneWidget);
      await tester.enterText(find.byType(TextFormField).last, '摘要先给结论');
      await tap('确认保存');
      expect(changes.single, ['a', 'hash', 'old', 'confirm', '摘要先给结论', null]);
      expect(find.text('关于我 0'), findsOneWidget);
    },
  );
}
