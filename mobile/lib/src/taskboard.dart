// 任务: the shapes of the backend's task board (node-app/src/taskboard.ts, GET /v1/taskboard)
// and the rules the phone shows them by — groups, counts, the checklist lines of 验收标准.
// Kept in one place so the home badge, the list and the detail agree.
import 'models.dart';

String _text(Object? value) => value is String ? value : '';
int _int(Object? value) => value is num ? value.round() : 0;
DateTime _time(Object? value) => DateTime.tryParse(_text(value)) ?? DateTime.fromMillisecondsSinceEpoch(0);

enum TaskStatus {
  todo('待开始'), doing('进行中'), decide('等你决定'), stuck('卡住了'), done('已完成'), dropped('已放弃');
  const TaskStatus(this.label);
  final String label;

  /// The order of the status menu and of the list's groups.
  static const order = [decide, stuck, doing, todo, done, dropped];
  /// Folded at the end of the list.
  bool get closed => this == done || this == dropped;
  static TaskStatus parse(String value) => values.firstWhere((item) => item.name == value, orElse: () => todo);
}

/// Whom a task is handed to. `toJson` is the body's `target`.
sealed class DispatchTarget {
  const DispatchTarget();
  factory DispatchTarget.fromJson(Map<String, dynamic> json) => switch (_text(json['kind'])) {
        'lead' => const LeadTarget(),
        'conversation' => ConversationTarget(_text(json['conversationId'])),
        _ => AccountTarget(_text(json['project']), _text(json['account'])),
      };
  Map<String, dynamic> toJson();
  /// 领航, 账号 or 会话: what kind of executor it is.
  String get kind;
}

class LeadTarget extends DispatchTarget {
  const LeadTarget();
  @override
  Map<String, dynamic> toJson() => {'kind': 'lead'};
  @override
  String get kind => '领航';
  @override
  bool operator ==(Object other) => other is LeadTarget;
  @override
  int get hashCode => 1;
}

class AccountTarget extends DispatchTarget {
  const AccountTarget(this.project, this.account);
  final String project, account;
  @override
  Map<String, dynamic> toJson() => {'kind': 'account', 'project': project, 'account': account};
  @override
  String get kind => '账号';
  @override
  bool operator ==(Object other) => other is AccountTarget && other.project == project && other.account == account;
  @override
  int get hashCode => Object.hash(project, account);
}

class ConversationTarget extends DispatchTarget {
  const ConversationTarget(this.conversationId);
  final String conversationId;
  @override
  Map<String, dynamic> toJson() => {'kind': 'conversation', 'conversationId': conversationId};
  @override
  String get kind => '会话';
  @override
  bool operator ==(Object other) => other is ConversationTarget && other.conversationId == conversationId;
  @override
  int get hashCode => conversationId.hashCode;
}

enum DispatchState {
  running('在做'), returned('交回了'), recalled('收回了');
  const DispatchState(this.label);
  final String label;
  static DispatchState parse(String value) => values.firstWhere((item) => item.name == value, orElse: () => running);
}

class TaskDispatch {
  TaskDispatch({required this.id, required this.target, required this.name, required this.brief, required this.state, required this.at, this.back, this.result = '', this.conversationId = ''});
  factory TaskDispatch.fromJson(Map<String, dynamic> json) => TaskDispatch(
        id: _text(json['id']), target: DispatchTarget.fromJson(asMap(json['target'])), name: _text(json['name']), brief: _text(json['brief']),
        state: DispatchState.parse(_text(json['state'])), at: _time(json['at']), back: json['back'] == null ? null : _time(json['back']),
        result: _text(json['result']), conversationId: _text(json['conversationId']));
  final String id, name, brief, result, conversationId;
  final DispatchTarget target;
  final DispatchState state;
  final DateTime at;
  /// When it was handed back or recalled.
  final DateTime? back;
  bool get running => state == DispatchState.running;
}

/// A progress report (进展) by an executor, or a log line (记录): when, by whom, what.
class TaskNote {
  TaskNote({required this.at, required this.by, required this.text});
  final DateTime at;
  final String by, text;
}

class Task {
  Task({required this.id, required this.title, required this.project, required this.status, required this.goal, required this.standard,
      required this.done, required this.all, required this.dispatches, required this.progress, required this.log, required this.updatedAt, this.fromLead = false});
  factory Task.fromJson(Map<String, dynamic> json) {
    final checked = asMap(json['checked']);
    return Task(
      id: _text(json['id']), title: _text(json['title']), project: _text(json['project']), status: TaskStatus.parse(_text(json['status'])),
      goal: _text(json['goal']), standard: _text(json['standard']), done: _int(checked['done']), all: _int(checked['all']),
      dispatches: parseList(json['dispatches'], TaskDispatch.fromJson),
      progress: parseList(json['progress'], (item) => TaskNote(at: _time(item['at']), by: _text(item['by']), text: _text(item['text']))),
      log: parseList(json['log'], (item) => TaskNote(at: _time(item['at']), by: _text(item['by']), text: _text(item['what']))),
      updatedAt: _time(json['updatedAt']), fromLead: json['source'] == 'lead',
    );
  }
  final String id, title, project, goal, standard;
  final TaskStatus status;
  /// 验收标准's checklist: ticked and all `- [ ]` / `- [x]` lines (the backend counts them).
  final int done, all;
  /// Oldest first, as the backend keeps them.
  final List<TaskDispatch> dispatches;
  final List<TaskNote> progress, log;
  final DateTime updatedAt;
  /// 领航 created it (在领航里建的).
  final bool fromLead;

  /// The latest dispatch still at work, for 「派给 X」.
  TaskDispatch? get running => dispatches.reversed.where((item) => item.running).firstOrNull;
  TaskNote? get lastReport => progress.isEmpty ? null : progress.last;
}

class TaskTargets {
  TaskTargets({this.lead = false, this.projects = const [], this.conversations = const []});
  factory TaskTargets.fromJson(Map<String, dynamic> json) => TaskTargets(
        lead: json['lead'] == true,
        projects: parseList(json['projects'], (item) => (id: _text(item['id']), accounts: (item['accounts'] is List ? (item['accounts'] as List).whereType<String>().toList() : const <String>[]))),
        conversations: parseList(json['conversations'], (item) => (id: _text(item['id']), name: _text(item['name']), projectId: _text(item['projectId']))),
      );
  final bool lead;
  final List<({String id, List<String> accounts})> projects;
  final List<({String id, String name, String projectId})> conversations;

  /// Every target, in the order the dispatch sheet lists them, with its label.
  List<({DispatchTarget target, String label})> get all => [
        if (lead) (target: const LeadTarget(), label: '领航'),
        for (final project in projects)
          for (final account in project.accounts) (target: AccountTarget(project.id, account), label: '${project.id} · $account'),
        for (final conversation in conversations) (target: ConversationTarget(conversation.id), label: '会话：${conversation.name}'),
      ];
}

class TaskBoard {
  TaskBoard({required this.tasks, required this.targets});
  factory TaskBoard.fromJson(Map<String, dynamic> json) => TaskBoard(tasks: parseList(json['tasks'], Task.fromJson), targets: TaskTargets.fromJson(asMap(json['targets'])));
  final List<Task> tasks;
  final TaskTargets targets;

  /// The home badge: how many wait for the user to decide.
  int get deciding => count(TaskStatus.decide);
  int count(TaskStatus status) => tasks.where((item) => item.status == status).length;

  /// Projects to filter by: those tasks can be dispatched in, then any other a task names.
  List<String> get projects => {for (final project in targets.projects) project.id, for (final task in tasks) if (task.project.isNotEmpty) task.project}.toList();

  /// The list's groups, in [TaskStatus.order]; each newest-updated first. [project] '' is 全部.
  List<({TaskStatus status, List<Task> tasks})> groups({String project = ''}) {
    final shown = tasks.where((item) => project.isEmpty || item.project == project).toList()..sort((a, b) => b.updatedAt.compareTo(a.updatedAt));
    return [for (final status in TaskStatus.order) (status: status, tasks: shown.where((item) => item.status == status).toList())];
  }

  Task? task(String id) => tasks.where((item) => item.id == id).firstOrNull;

  /// The board with [task] put in place of its old self (or first, when new).
  TaskBoard put(Task task) {
    final index = tasks.indexWhere((item) => item.id == task.id);
    return TaskBoard(tasks: index < 0 ? [task, ...tasks] : ([...tasks]..[index] = task), targets: targets);
  }

  TaskBoard without(String id) => TaskBoard(tasks: tasks.where((item) => item.id != id).toList(), targets: targets);
}

/// A checklist line of 验收标准; the same rule as the backend's (taskboard.ts BOX).
final checkLine = RegExp(r'^(\s*[-*+]\s+)\[( |x|X)\]');

/// 验收标准 cut into runs of plain Markdown and checklist lines; a line's `index` is its place among checklist lines (what POST check takes).
List<({String markdown, int index, bool done, String text})> standardParts(String standard) {
  final parts = <({String markdown, int index, bool done, String text})>[];
  final plain = <String>[];
  var index = 0;
  void flush() {
    if (plain.join().trim().isNotEmpty) parts.add((markdown: plain.join('\n'), index: -1, done: false, text: ''));
    plain.clear();
  }
  for (final line in standard.split('\n')) {
    final match = checkLine.firstMatch(line);
    if (match == null) { plain.add(line); continue; }
    flush();
    parts.add((markdown: '', index: index++, done: match.group(2) != ' ', text: line.substring(match.end).trim()));
  }
  flush();
  return parts;
}

/// The first line of some Markdown as plain text, for a list row.
String firstLine(String markdown) {
  final line = markdown.split('\n').firstWhere((item) => item.trim().isNotEmpty, orElse: () => '');
  return line.replaceFirst(RegExp(r'^\s*(#{1,6}\s+|>\s?|[-*+]\s+(\[[ xX]\]\s*)?|\d+[.)]\s+)'), '').replaceAll(RegExp(r'[`*]'), '').trim();
}
