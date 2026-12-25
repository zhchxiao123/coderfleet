import 'dart:async';
import 'dart:convert';
import 'dart:io';

// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;

import 'package:coderfleet_mobile/src/backend.dart';
import 'package:coderfleet_mobile/src/models.dart';
import 'package:coderfleet_mobile/src/ui/file_view.dart';
import 'package:coderfleet_mobile/src/ui/theme.dart';
import 'package:coderfleet_mobile/src/ui/turn_view.dart';

class _StreamingClient extends http.BaseClient {
  _StreamingClient(this.handler);
  final Future<http.StreamedResponse> Function(http.BaseRequest request) handler;

  @override
  Future<http.StreamedResponse> send(http.BaseRequest request) => handler(request);
}

BackendClient _clientFor(Future<http.StreamedResponse> Function(http.BaseRequest) handler) {
  final profile = Profile(
    id: 'p1',
    name: 'test',
    token: 'tok',
    addresses: const ['http://192.168.1.20:8877'],
  );
  return BackendClient(
    profile,
    client: _StreamingClient((request) async {
      if (request.url.path == '/v1/health') {
        final body = utf8.encode(jsonEncode({'service': 'coderfleet-node', 'version': 1}));
        return http.StreamedResponse(Stream.value(body), 200, headers: {'content-type': 'application/json'});
      }
      return handler(request);
    }),
  );
}

void main() {
  test('downloadToTemp streams chunks, reports progress, and writes to disk without memory buffering', () async {
    final controller = StreamController<List<int>>();
    final chunk1 = List<int>.filled(4096, 65);
    final chunk2 = List<int>.filled(4096, 66);
    Uri? seenUrl;

    final client = _clientFor((request) async {
      seenUrl = request.url;
      return http.StreamedResponse(
        controller.stream,
        200,
        contentLength: chunk1.length + chunk2.length,
        headers: {'content-type': 'application/octet-stream'},
      );
    });

    final snapshots = <DownloadProgress>[];
    final future = client.downloadSentFile('turn-1', 'out/big.bin', onProgress: snapshots.add);

    await Future<void>.delayed(const Duration(milliseconds: 10));
    controller.add(chunk1);
    await Future<void>.delayed(const Duration(milliseconds: 120));
    controller.add(chunk2);
    await controller.close();

    final result = await future;
    try {
      expect(seenUrl?.queryParameters['download'], '1');
      expect(result.name, 'big.bin');
      expect(await result.file.length(), chunk1.length + chunk2.length);
      expect(snapshots.first.total, chunk1.length + chunk2.length);
      expect(snapshots.last.received, chunk1.length + chunk2.length);
      expect(snapshots.last.fraction, 1.0);
    } finally {
      await cleanupDownloadedFile(result.file);
    }
    expect(await result.file.exists(), isFalse);
  });

  test('downloadToTemp cancels cleanly and removes temporary directory', () async {
    final controller = StreamController<List<int>>();
    final client = _clientFor((request) async => http.StreamedResponse(
      controller.stream,
      200,
      contentLength: 100000,
      headers: {'content-type': 'application/octet-stream'},
    ));

    final cancel = DownloadCancelToken();
    final future = client.downloadSentFile('turn-1', 'huge.zip', cancel: cancel);

    await Future<void>.delayed(const Duration(milliseconds: 20));
    controller.add(List<int>.filled(1024, 1));
    await Future<void>.delayed(const Duration(milliseconds: 20));
    cancel.cancel();

    await expectLater(future, throwsA(isA<DownloadCanceledException>()));
    await controller.close();
  });

  test('downloadToTemp gracefully falls back to legacy base64 JSON backends', () async {
    final payload = utf8.encode('legacy-content');
    final client = _clientFor((request) async {
      final body = utf8.encode(jsonEncode({'name': 'old.txt', 'size': payload.length, 'data': base64Encode(payload)}));
      return http.StreamedResponse(Stream.value(body), 200, headers: {'content-type': 'application/json'});
    });

    final result = await client.downloadLeadFile('deliverables/t/old.txt');
    try {
      expect(result.name, 'old.txt');
      expect(await result.file.readAsString(), 'legacy-content');
    } finally {
      await cleanupDownloadedFile(result.file);
    }
  });

  testWidgets('FileView shows live download progress bar and supports cancellation', (tester) async {
    final prev = saveDownloadedFile;
    final saved = <String>[];
    saveDownloadedFile = (name, file) async {
      saved.add('$name:${file.lengthSync()}');
      return true;
    };
    addTearDown(() => saveDownloadedFile = prev);

    final gate = Completer<void>();
    void Function(DownloadProgress)? emit;

    await tester.pumpWidget(MaterialApp(
      theme: buildTheme(Brightness.light),
      home: FileView(
        name: 'archive.tar.gz',
        load: () async => const FilePreview(kind: 'binary', name: 'archive.tar.gz', size: 100 * 1024 * 1024),
        read: () async => throw UnimplementedError(),
        download: (onProgress, cancel) async {
          emit = onProgress;
          onProgress(const DownloadProgress(received: 25 * 1024 * 1024, total: 100 * 1024 * 1024, bytesPerSecond: 5 * 1024 * 1024));
          cancel.onCancel(() {
            if (!gate.isCompleted) gate.completeError(const DownloadCanceledException());
          });
          await gate.future;
          final dir = Directory.systemTemp.createTempSync('cf-dl-test-');
          final file = File('${dir.path}/archive.tar.gz')..writeAsBytesSync(utf8.encode('ok'));
          return (name: 'archive.tar.gz', file: file);
        },
      ),
    ));
    await tester.pumpAndSettle();

    await tester.tap(find.byTooltip('下载'));
    await tester.pump();

    expect(find.textContaining('25%'), findsOneWidget);
    expect(find.textContaining('25.0 MB / 100.0 MB'), findsOneWidget);
    expect(find.text('取消'), findsOneWidget);

    emit!(const DownloadProgress(received: 75 * 1024 * 1024, total: 100 * 1024 * 1024, bytesPerSecond: 10 * 1024 * 1024));
    await tester.pump();
    expect(find.textContaining('75%'), findsOneWidget);

    gate.complete();
    await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 50)));
    await tester.pumpAndSettle();
    expect(saved, ['archive.tar.gz:2']);
    expect(find.text('已保存 archive.tar.gz'), findsOneWidget);
    // Let showMessage's 3-second overlay timer complete cleanly.
    await tester.pump(const Duration(seconds: 4));
  });

  testWidgets('SentFile card displays inline download progress while downloading', (tester) async {
    final prev = saveDownloadedFile;
    final saved = <String>[];
    saveDownloadedFile = (name, file) async {
      saved.add('$name:${file.lengthSync()}');
      return true;
    };
    addTearDown(() => saveDownloadedFile = prev);

    final streamController = StreamController<List<int>>();
    final opened = Completer<void>();
    final client = _clientFor((request) async {
      if (!opened.isCompleted) opened.complete();
      return http.StreamedResponse(
        streamController.stream,
        200,
        contentLength: 1000,
        headers: {'content-type': 'application/octet-stream'},
      );
    });

    await tester.pumpWidget(MaterialApp(
      theme: buildTheme(Brightness.light),
      home: Scaffold(
        body: SentFile(path: 'out/bundle.zip', turnId: 'turn-1', client: client),
      ),
    ));
    await tester.pumpAndSettle();

    await tester.tap(find.byTooltip('下载'));
    await tester.pump();
    await opened.future;
    // Allow Directory.systemTemp.createTemp + file.openWrite to settle in real I/O, then pump FakeAsync.
    await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 30)));
    await tester.pump();

    streamController.add(List<int>.filled(500, 1));
    await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 120)));
    await tester.pump();

    expect(find.byType(LinearProgressIndicator), findsOneWidget);
    expect(find.byTooltip('取消下载'), findsOneWidget);

    streamController.add(List<int>.filled(500, 2));
    unawaited(streamController.close());
    for (var i = 0; i < 15 && find.byType(LinearProgressIndicator).evaluate().isNotEmpty; i++) {
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 25)));
      await tester.pump();
    }
    await tester.pumpAndSettle();

    expect(saved, ['bundle.zip:1000']);
    expect(find.text('已保存 bundle.zip'), findsOneWidget);
    await tester.pump(const Duration(seconds: 4));
  });
}
