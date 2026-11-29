// The card for a file an answer sends, on a phone-width screen and a wide one,
// with a long file name and a deep path.
import 'dart:io';

// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:coderfleet_mobile/src/ui/turn_view.dart';

import 'fake_backend.dart';
import 'test_app.dart';

final out = Platform.environment['SHOTS'] ?? '/tmp/cf-mobile-shots';

const name = 'coderfleet-lead-agent-conversation-fold-panel-verification-report-2026-11-28.md';
const path = 'node-app/test/fixtures/lead-ui/very/deep/directory/structure/$name';

void main() {
  for (final width in [360.0, 390.0, 1024.0]) {
    testWidgets('a long file name on a ${width.toInt()} wide screen shows its start, its path and a full-size download button', (tester) async {
      tester.view.physicalSize = Size(width * 3, 844 * 3);
      tester.view.devicePixelRatio = 3;
      addTearDown(tester.view.reset);
      final backend = FakeBackend()..seedDemo();
      final conversation = backend.conversation('coderfleet', '长文件名');
      const answer = '文件在这里：\n\n<!-- CF_SEND: /workspace/$path -->\n\n完成。';
      backend.addTurn(conversation['id'] as String, {'prompt': '导出', 'answer': answer, 'blocks': [{'kind': 'text', 'text': answer}]});
      await pumpApp(tester, backend);
      await tester.tap(find.text('长文件名'));
      await settle(tester);
      await screenshot(tester, '$out/sent-file-${width.toInt()}.png');
      expect(tester.takeException(), isNull, reason: 'no overflow or layout error');

      final card = tester.getRect(find.byType(FileChip));
      final title = find.text(name);
      final detail = find.text(path);
      final button = find.byTooltip('下载');
      expect(title, findsOneWidget);
      expect(detail, findsOneWidget);
      // The card stays inside the screen and does not stretch across a wide one.
      expect(card.left, greaterThanOrEqualTo(0));
      expect(card.right, lessThanOrEqualTo(width));
      expect(card.width, lessThanOrEqualTo(420));
      // The name gets most of the card, cut with an ellipsis, not squeezed to "…".
      final nameRect = tester.getRect(title);
      expect(nameRect.width, greaterThan(card.width * 0.45));
      expect(tester.widget<Text>(title).overflow, TextOverflow.ellipsis);
      expect(tester.getRect(detail).top, greaterThanOrEqualTo(nameRect.bottom - 1), reason: 'path sits under the name');
      expect(tester.getRect(detail).bottom, lessThanOrEqualTo(card.bottom), reason: 'both lines fit in the card');
      // The download button keeps its own size (a compact IconButton, 36 × 32) at the right edge of the card.
      final buttonRect = tester.getRect(button);
      expect(buttonRect.size, const Size(36, 32));
      expect(buttonRect.left, greaterThan(nameRect.right - 1));
      expect(card.right - buttonRect.right, lessThan(8));
      expect(buttonRect.center.dy, closeTo(card.center.dy, 2));
      await teardown(tester);
    });
  }

  testWidgets('a marker with "…" for a path, as an agent wrote when saying no file was needed, is text, not a file card', (tester) async {
    tester.view.physicalSize = const Size(390 * 3, 844 * 3);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
    final backend = FakeBackend()..seedDemo();
    final conversation = backend.conversation('coderfleet', '没有文件');
    const answer = "- but no test covers it.\n\n<!-- CF_SEND: … --> not needed; changes are in the branch's working tree (`cf/x`), uncommitted.";
    backend.addTurn(conversation['id'] as String, {'prompt': '改', 'answer': answer, 'blocks': [{'kind': 'text', 'text': answer}]});
    await pumpApp(tester, backend);
    await tester.tap(find.text('没有文件'));
    await settle(tester);
    await screenshot(tester, '$out/sent-file-placeholder-390.png');
    expect(tester.takeException(), isNull);
    expect(find.byType(FileChip), findsNothing);
    expect(find.byTooltip('下载'), findsNothing);
    expect(find.textContaining("CF_SEND: …", findRichText: true), findsOneWidget);
    expect(find.textContaining("not needed; changes are in the branch's working tree", findRichText: true), findsOneWidget);
    await teardown(tester);
  });
}
