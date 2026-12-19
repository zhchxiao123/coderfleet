// Runnable with the Dart SDK alone. The browser smoke test consumes the same fixture.
import 'dart:convert';
import 'dart:io';

import 'package:coderfleet_mobile/src/clock.dart';
import 'package:coderfleet_mobile/src/management.dart';

void main() {
  final sample = jsonDecode(File('test/fixtures/management.json').readAsStringSync());
  final accounts = records(sample['accounts']), projects = records(sample['projects']);
  var checks = 0;
  void check(dynamic found, dynamic expected) {
    if (found is Map && expected is Map) {
      if (found.length != expected.length) throw StateError('Wrong keys: $found, expected $expected');
      for (final key in expected.keys) {
        check(found[key], expected[key]);
      }
      return;
    }
    if (jsonEncode(found) != jsonEncode(expected)) throw StateError('Expected $expected, got $found');
    checks++;
  }

  timeSource = () => DateTime.utc(2026, 12, 12, 12);
  setWorkspaceZone('Asia/Shanghai');
  check(dockerReady(sample['overview']['docker']), true);
  check(dockerReady(''), false);
  check(dockerReady(null), false);
  check(accounts.map(available).toList(), [false, true, false, true]);
  check(
    available({
      ...accounts[1],
      'usage': {'error': 'unauthorized'},
    }),
    false,
  );
  check(suggestAccount('codex', accounts), 'codex-3');
  check(usageLabel(accounts[1]), '容器里连不上额度接口，这是5 分钟前的数字');
  check(usageLabel(accounts.first), '还没有登录');
  check(highestUsage(accounts[1]), 90);
  check(
    highestUsage({
      'usage': {
        'pools': [
          {'used': 7},
          {'used': 78},
        ],
      },
    }),
    78,
  );
  final pool = {
    'usage': {
      'pools': [
        {'id': 'one', 'used': 7},
        {'id': 'two', 'used': 78},
      ],
    },
  };
  check(chatWindows(pool, 'one-2').single['used'], 7);
  check(chatWindows(pool, '').single['used'], 78);
  check(chatWindows(accounts[1], '').length, 2);
  final agyWeekly = {
    'usage': {
      'pools': [
        {
          'id': 'gemini',
          'label': 'Gemini',
          'used': 12,
          'resetsAt': '2026-12-12T15:00:00Z',
          'sevenDay': {'used': 88, 'resetsAt': '2026-12-15T07:18:00Z'},
        },
        {
          'id': 'claude',
          'label': 'Claude / GPT',
          'prefixes': ['claude', 'gpt'],
          'used': 5,
          'resetsAt': '2026-12-12T16:00:00Z',
          'sevenDay': {'used': 30, 'resetsAt': '2026-12-16T00:00:00Z'},
        },
      ],
    },
  };
  check(windows(agyWeekly).map((w) => [w['label'], w['used']]).toList(), [
    ['Gemini 5 小时', 12],
    ['Gemini 本周', 88],
    ['Claude / GPT 5 小时', 5],
    ['Claude / GPT 本周', 30],
  ]);
  check(highestUsage(agyWeekly), 88);
  check(chatWindows(agyWeekly, 'gemini-4-neon-high').map((w) => [w['label'], w['used']]).toList(), [
    ['Gemini 5 小时', 12],
    ['Gemini 本周', 88],
  ]);
  check(chatWindows(agyWeekly, 'gpt-oss-120b').map((w) => [w['label'], w['used']]).toList(), [
    ['Claude / GPT 5 小时', 5],
    ['Claude / GPT 本周', 30],
  ]);
  check(chatWindows(agyWeekly, '').map((w) => [w['label'], w['used']]).toList(), [
    ['Gemini 5 小时', 12],
    ['Gemini 本周', 88],
  ]);
  check(resetLabel('2026-12-12T13:00:00Z'), '21:00 重置');
  check(resetLabel('2026-12-13T13:00:00Z'), '周日 21:00 重置');
  for (final error in ['unauthorized', 'no_credentials', 'no_running_container', 'token_stale']) {
    check(canRetryUsage(error), false);
  }
  check(canRetryUsage('network_error'), true);
  check(usageProblem('http_503'), '额度没查到（额度接口返回 503）');
  check(containerActions(projects), ['start', 'restart', 'stop']);
  check(
    containerActions([
      {...projects.last, 'active': false},
    ]),
    [],
  );
  check(containerState('exited'), '已停止');
  check(containerState('paused'), '已暂停');
  check(containerState('dead'), '异常');
  check(pinnedFirst(projects, ['lab'], (p) => p['id']).first['id'], 'lab');
  final chosen = ['codex-2'];
  check(accounts.map((a) => selectionReason(a, accounts, chosen)).toList(), [
    '每种账号只能选一个',
    '',
    '代理设置和已选的账号不一样',
    '',
  ]);
  chosen.clear();
  check(selectionReason(accounts.first, accounts, chosen), '');
  chosen.addAll(['codex-2', 'claude-2']);
  final input = {
    'name': ' demo-project ',
    'path': ' /data/demo-project ',
    'mode': 'existing',
    'start': 'no',
    'url': 'https://example.test/Org/Demo_Project.git?x',
    'commit': 'yes',
  };
  check(projectSlug(input['url']!), 'demo-project');
  check(projectRequest(input, chosen), sample['expected']);
  final clone = projectRequest({...input, 'mode': 'clone'}, chosen);
  check(clone['start'], true);
  check(clone.containsKey('commit'), false);
  check(clone['url'], input['url']);
  final init = projectRequest({...input, 'mode': 'init'}, chosen);
  check(init['commit'], true);
  check(init.containsKey('url'), false);
  check(
    operationStatus({
      'status': 'running',
      'kind': 'pull',
      'step': {'current': 1, 'total': 4},
    }),
    '1/4 层',
  );
  check(operationStatus({'status': 'failed'}), '失败');
  check(operationLabel({'kind': 'restart', 'target': 'demo'}), '重启 demo');
  stdout.writeln('Mobile management rules: $checks checks passed');
}
