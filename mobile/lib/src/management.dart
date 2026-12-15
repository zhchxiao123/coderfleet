// Display and request rules shared across the mobile management screens.
// Kept independent of the widget tree so the desktop fixtures can exercise them too.
import 'clock.dart';
import 'models.dart';

typedef Json = Map<String, dynamic>;
List<Json> records(Object? items) => items is List ? items.map(asMap).toList() : [];

String containerState(String? state) =>
    const {
      'running': '运行中',
      'exited': '已停止',
      'created': '未启动',
      'restarting': '重启中',
      'paused': '已暂停',
      'missing': '未创建',
      'dead': '异常',
    }[state] ??
    (state == null || state.isEmpty ? '未知' : state);

bool available(Json a) => a['auth'] == 'env'
    ? (a['envKeys'] as List? ?? []).isNotEmpty || records(a['providers']).isNotEmpty
    : a['hasLogin'] == true && !['unauthorized', 'no_credentials'].contains(asMap(a['usage'])['error']);

List<Json> windows(Json account) {
  final usage = asMap(account['usage']);
  if (usage['pools'] != null) return records(usage['pools']);
  return [
    for (final e in {'fiveHour': '5 小时', 'sevenDay': '本周'}.entries)
      if (usage[e.key] != null) {...asMap(usage[e.key]), 'label': e.value},
  ];
}

num highestUsage(Json a) => windows(a).fold<num>(-1, (max, e) => e['used'] > max ? e['used'] : max);

bool canRetryUsage(String? error) =>
    error != null &&
    error.isNotEmpty &&
    !const {'unauthorized', 'no_credentials', 'no_running_container', 'token_stale'}.contains(error);
String usageProblem(String error) =>
    const {
      'unauthorized': '登录已过期，重新登录后才能查额度',
      'no_credentials': '还没有登录',
      'rate_limited': '额度查询太频繁，稍后再试',
      'network_error': '容器里连不上额度接口',
      'no_running_container': '启动这个账号的一个项目后显示额度',
      'probe_failed': '容器里的额度查询没有跑起来',
      'token_stale': '下次对话时更新额度',
    }[error] ??
    (RegExp(r'^http_\d+$').hasMatch(error) ? '额度没查到（额度接口返回 ${error.substring(5)}）' : '额度没查到（$error）');

String elapsedLabel(String? iso) {
  final at = DateTime.tryParse(iso ?? '');
  if (at == null) return '';
  final delta = currentTime().difference(at);
  if (delta.inMinutes < 1) return '刚刚';
  if (delta.inHours < 1) return '${delta.inMinutes} 分钟前';
  if (delta.inDays < 1) return '${delta.inHours} 小时前';
  if (delta.inDays < 7) return '${delta.inDays} 天前';
  final day = wallTime(at);
  return '${day.month}月${day.day}日';
}

String resetLabel(String? iso) {
  final at = DateTime.tryParse(iso ?? '');
  if (at == null) return '';
  final wall = wallTime(at);
  final weekday = at.difference(currentTime()).inHours < 20 ? '' : '周${"一二三四五六日"[wall.weekday - 1]} ';
  return '$weekday${wall.toString().substring(11, 16)} 重置';
}

String usageLabel(Json account) {
  final usage = asMap(account['usage']);
  if (account['usage'] == null) return '';
  final error = usage['error'] as String? ?? '';
  final age = elapsedLabel(usage['fetchedAt']);
  if (windows(account).isEmpty) {
    if (error.isNotEmpty) return usageProblem(error);
    return age.isEmpty ? '启动这个账号的一个项目后显示额度' : '这个账号没有返回额度';
  }
  if (error.isNotEmpty) return '${usageProblem(error)}，这是${age.isEmpty ? "上次" : age}的数字';
  return age.isEmpty ? '' : '$age更新';
}

String selectionReason(Json account, List<Json> all, List<String> names, {String? locked}) {
  if (names.contains(account['name'])) return account['name'] == locked ? '项目建在这个账号上' : '';
  final chosen = all.where((a) => names.contains(a['name']));
  if (chosen.any((a) => a['type'] == account['type'])) return '每种账号只能选一个';
  if (chosen.any((a) => a['proxy'] != account['proxy'])) return '代理设置和已选的账号不一样';
  return '';
}

String projectSlug(String value) {
  final parts = value
      .trim()
      .split(RegExp('[?#]'))
      .first
      .replaceFirst(RegExp(r'\.git/?$', caseSensitive: false), '')
      .split(RegExp(r'[/\\]'))
      .where((e) => e.isNotEmpty);
  return (parts.lastOrNull ?? '')
      .replaceAll(RegExp('[^A-Za-z0-9-]+'), '-')
      .replaceAll(RegExp(r'^-+|-+$'), '')
      .toLowerCase();
}

Json projectRequest(Json input, List<String> chosen) {
  final mode = input['mode'];
  return {
    'name': input['name'].trim(),
    'accounts': List<String>.of(chosen),
    'mode': mode,
    'path': input['path'].trim(),
    if (mode == 'clone') 'url': input['url'].trim(),
    if (mode == 'init') 'commit': input['commit'] == 'yes',
    'start': mode != 'existing' || input['start'] != 'no',
  };
}

String suggestAccount(String type, List<Json> accounts) {
  final names = accounts.map((a) => a['name']).toSet();
  for (var n = 1; ; n++) {
    final name = n == 1 ? type : '$type-$n';
    if (!names.contains(name)) return name;
  }
}

List<String> containerActions(List<Json> projects) {
  final containers = projects.where((p) => p['runtime'] == 'container');
  return [
    if (containers.any((p) => p['active'] == true && p['state'] != 'running')) 'start',
    if (containers.any((p) => p['state'] == 'running')) ...['restart', 'stop'],
  ];
}

List<T> pinnedFirst<T>(Iterable<T> all, List<String> pins, String Function(T) id) {
  final byId = {for (final item in all) id(item): item};
  return [
    for (final pin in pins)
      if (byId.containsKey(pin)) byId[pin] as T,
    for (final item in all)
      if (!pins.contains(id(item))) item,
  ];
}

bool dockerReady(Object? value) => value == true || value is String && value.trim().isNotEmpty;
String operationLabel(Json item) {
  final kind = item['kind'];
  if (kind == 'build') return '构建镜像';
  if (kind == 'pull') return '下载镜像';
  if (kind == 'relay-pull') return '下载 Goost 镜像';
  final action = const {'create': '创建', 'start': '启动', 'stop': '停止', 'restart': '重启', 'remove': '删除'}[kind] ?? kind;
  return "$action ${item['target']}";
}

String operationStatus(Json item) {
  if (item['status'] == 'failed') return '失败';
  if (item['status'] == 'succeeded') return '已完成';
  final step = asMap(item['step']);
  if (step.isEmpty) return '进行中';
  final count = "${step['current']}/${step['total']}";
  return ['pull', 'relay-pull'].contains(item['kind']) ? '$count 层' : '第 $count 步';
}

List<Json> chatWindows(Json account, String model) {
  final all = windows(account);
  if (all.isEmpty || asMap(account['usage'])['pools'] == null) return all;
  final found = all.where((p) => model.isNotEmpty && p['id'] is String && model.startsWith(p['id'])).firstOrNull;
  return [found ?? all.reduce((a, b) => a['used'] >= b['used'] ? a : b)];
}
