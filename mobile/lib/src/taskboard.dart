// 任务: the shapes of the backend's task board (node-app/src/taskboard.ts, GET /v1/taskboard)
// and the rules the phone shows them by — statuses, groups, counts, the checklist lines of 验收标准.
// Kept in one place so the list and the detail agree.
import 'models.dart';
import 'clock.dart';

String _text(Object? value) => value is String ? value : '';
int _int(Object? value) => value is num ? value.round() : 0;
List<String> _paths(Object? value) => value is List ? [for (final item in value) if (item is String && item.startsWith(taskUploads)) item] : const [];
DateTime _time(Object? value) => DateTime.tryParse(_text(value)) ?? DateTime.fromMillisecondsSinceEpoch(0);

/// The backend's three statuses (STATUS_LABEL in taskboard.ts), in the status menu's order. The work moves them by
/// itself (a dispatch that starts: 进行中; everything handed out came back: 结束); the user can pick any of them.
enum TaskStatus {
  todo('待开始'), doing('进行中'), done('结束');
  const TaskStatus(this.label);
  final String label;

  /// Folded at the end of the list; the only status a task can be deleted in.
  bool get closed => this == done;
  /// Older names read the backend's way: 等你决定 / 卡住了 were 进行中 with something waiting, 已放弃 an end.
  /// Anything else unknown is 待开始.
  static TaskStatus parse(String value) => switch (value) {
        'doing' || 'decide' || 'stuck' => doing,
        'done' || 'dropped' => done,
        _ => todo,
      };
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
  /// Takes a 打法: an account or a conversation; 领航 picks its own way.
  bool get branchable => this is! LeadTarget;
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

/// The branch work of a dispatch (在独立分支上做; what 做完为止 was): worked in its own git branch,
/// reviewed by another account, merged only when the user takes it (收下).
class DispatchJob {
  DispatchJob({required this.state, this.phase = '', this.review = '', this.reason = '', this.accepting = false, this.branch = ''});
  factory DispatchJob.fromJson(Map<String, dynamic> json) => DispatchJob(
        state: _text(json['state']), phase: _text(json['phase']), review: _text(json['review']), reason: _text(json['reason']),
        accepting: json['accepting'] == true, branch: _text(json['branch']));
  /// 'working', 'waiting', 'review', 'accepted' or 'discarded'.
  final String state;
  /// 'reviewing' while another account looks it over.
  final String phase;
  /// The review's verdict: 'pass', 'changes', 'unclear', 'failed' or ''.
  final String review, reason, branch;
  /// Being merged now.
  final bool accepting;

  /// Not yet taken or thrown away: its branch still holds the work.
  bool get open => state == 'working' || state == 'waiting' || state == 'review';
  /// 收下 and 丢弃 are offered.
  bool get settleable => (state == 'review' || state == 'waiting') && !accepting;

  /// One line on where it stands; '' once it is closed (the dispatch's result says how it ended).
  String get label {
    if (accepting) return '正在合并';
    if (phase == 'reviewing') return '复审中';
    return switch (state) {
      'working' => '在分支里做',
      'waiting' => '停下来等你',
      'review' => review == 'pass' ? '复审通过，等你收下' : '做完了，等你看',
      _ => '',
    };
  }
}

/// What a branch changed (GET `…/dispatches/<id>/changes`).
class BranchChanges {
  BranchChanges({required this.files, required this.added, required this.removed});
  factory BranchChanges.fromJson(Map<String, dynamic> json) => BranchChanges(
        files: parseList(json['files'], (item) => (path: _text(item['path']), added: _int(item['added']), removed: _int(item['removed']), status: _text(item['status']))),
        added: _int(json['added']), removed: _int(json['removed']));
  /// `status` is 'added', 'modified' or 'deleted'.
  final List<({String path, int added, int removed, String status})> files;
  final int added, removed;

  /// 改了 N 个文件 +a −b
  String get summary => '改了 ${files.length} 个文件 +$added −$removed';
}

/// A 打法 a dispatch can pick (GET `taskboard`): how the work is done. [says]: what picking it means for the work
/// (its own branch, an independent check), in the backend's words; both Apps show that line under the choice.
class Playbook {
  Playbook({required this.id, required this.name, this.when = '', this.branch = false, this.review = false, this.says = ''});
  factory Playbook.fromJson(Map<String, dynamic> json) => Playbook(id: _text(json['id']), name: _text(json['name']), when: _text(json['when']),
      branch: json['branch'] == true, review: json['review'] == true, says: _text(json['says']));
  final String id, name, when, says;
  final bool branch, review;
}

class TaskDispatch {
  TaskDispatch({required this.id, required this.target, required this.name, required this.brief, required this.state, required this.at, this.back, this.result = '', this.conversationId = '',
      this.branch = false, this.branchNote = '', this.job, this.briefIsGoal = false, this.handedBack, this.playbook = '', this.says = ''});
  factory TaskDispatch.fromJson(Map<String, dynamic> json) => TaskDispatch(
        id: _text(json['id']), target: DispatchTarget.fromJson(asMap(json['target'])), name: _text(json['name']), brief: _text(json['brief']),
        state: DispatchState.parse(_text(json['state'])), at: _time(json['at']), back: json['back'] == null ? null : _time(json['back']),
        result: _text(json['result']), conversationId: _text(json['conversationId']),
        branch: json['branch'] == true, branchNote: _text(json['branchNote']), job: json['job'] is Map ? DispatchJob.fromJson(asMap(json['job'])) : null, briefIsGoal: json['briefIsGoal'] == true,
        handedBack: _text(json['handedBack']).isEmpty ? null : _time(json['handedBack']),
        playbook: json['playbook'] is Map ? _text(asMap(json['playbook'])['name']) : '',
        says: json['stand'] is Map ? _text(asMap(json['stand'])['says']) : '');
  final String id, name, brief, result, conversationId;
  /// The name of the 打法 it was handed with; '' when none was picked.
  final String playbook;
  /// Where it stands while it runs, in the backend's words (轮到谁); '' when ended, or from a backend that does not say.
  final String says;
  /// The line under a dispatch with branch work: the backend's words, else (an older backend) the job's own.
  String get standing => says.isNotEmpty ? says : job?.label ?? '';
  final DispatchTarget target;
  final DispatchState state;
  final DateTime at;
  /// When it was handed back or recalled.
  final DateTime? back;
  /// Asked to work in its own branch (独立分支).
  final bool branch;
  /// Why the branch wanted was not opened (the work then ran in the project directory).
  final String branchNote;
  final DispatchJob? job;
  /// The brief only says the goal again (the backend decides it, for both Apps): one line instead of the goal twice.
  final bool briefIsGoal;
  /// Branch work that handed its result back while its branch is still open: it stays running, its result kept,
  /// until it is taken in (收下) or thrown away (丢弃).
  final DateTime? handedBack;
  bool get running => state == DispatchState.running;
  /// Handed back, waiting for 收下 or 丢弃.
  bool get waitingToSettle => running && handedBack != null;
}

/// A progress report (进展) by an executor, or a log line (记录): when, by whom, what.
class TaskNote {
  TaskNote({required this.at, required this.by, required this.text});
  final DateTime at;
  final String by, text;
}

class Task {
  Task({required this.id, required this.title, required this.project, required this.status, required this.goal, required this.standard,
      required this.done, required this.all, required this.dispatches, required this.progress, required this.log, required this.createdAt, required this.updatedAt, this.fromLead = false, this.fromSchedule = false, this.scheduleId = '', this.turn = '', this.turnWho = '',
      this.parent = '', this.parentTitle = '', this.blocked = false, this.blockers = const [], this.children = const [], this.auto = false, this.landing = false, this.integration = '', this.integrationBase = '', this.goalFiles = const [], this.standardFiles = const []});
  factory Task.fromJson(Map<String, dynamic> json) {
    final checked = asMap(json['checked']);
    return Task(
      id: _text(json['id']), title: _text(json['title']), project: _text(json['project']), status: TaskStatus.parse(_text(json['status'])),
      goal: _text(json['goal']), standard: _text(json['standard']), goalFiles: _paths(json['goalFiles']), standardFiles: _paths(json['standardFiles']), done: _int(checked['done']), all: _int(checked['all']),
      dispatches: parseList(json['dispatches'], TaskDispatch.fromJson),
      progress: parseList(json['progress'], (item) => TaskNote(at: _time(item['at']), by: _text(item['by']), text: _text(item['text']))),
      log: parseList(json['log'], (item) => TaskNote(at: _time(item['at']), by: _text(item['by']), text: _text(item['what']))),
      createdAt: _time(json['createdAt']), updatedAt: _time(json['updatedAt']), fromLead: json['source'] == 'lead', fromSchedule: json['source'] == 'schedule', scheduleId: _text(json['scheduleId']),
      turn: json['turn'] is Map ? _text(asMap(json['turn'])['label']) : '', turnWho: json['turn'] is Map ? _text(asMap(json['turn'])['who']) : '',
      parent: _text(json['parent']), parentTitle: _text(json['parentTitle']), blocked: json['blocked'] == true,
      auto: json['auto'] == true, landing: json['landing'] == true,
      integration: json['integration'] is Map ? _text(asMap(json['integration'])['branch']) : '', integrationBase: json['integration'] is Map ? _text(asMap(json['integration'])['baseBranch']) : '',
      blockers: parseList(json['blockers'], (item) => (id: _text(item['id']), title: _text(item['title']), done: _text(item['status']) == 'done')),
      children: parseList(json['children'], (item) => (id: _text(item['id']), title: _text(item['title']), status: TaskStatus.parse(_text(item['status'])), blocked: item['blocked'] == true,
          done: _int(asMap(item['checked'])['done']), all: _int(asMap(item['checked'])['all']))),
    );
  }
  final String id, title, project, goal, standard;
  /// Files given with 目标 / 验收标准: paths under [taskUploads], in the order added (none on an older task).
  final List<String> goalFiles, standardFiles;
  final TaskStatus status;
  /// 验收标准's checklist: ticked and all `- [ ]` / `- [x]` lines (the backend counts them).
  final int done, all;
  /// Oldest first, as the backend keeps them.
  final List<TaskDispatch> dispatches;
  final List<TaskNote> progress, log;
  final DateTime createdAt, updatedAt;
  /// 领航 created it (在领航里建的).
  final bool fromLead;
  /// A run of a 定时 item created it (定时跑的); [scheduleId] names the item.
  final bool fromSchedule;
  final String scheduleId;
  /// 轮到谁, as the backend says it: [turn] the chip's words (AI 在做 / 领航在核对 / 等你), [turnWho] `ai` | `check` | `you`; '' when nothing runs.
  final String turn, turnWho;
  /// The task it is a part of (a spec and its tickets): its id and title; '' when none.
  final String parent, parentTitle;
  /// The tasks it waits for, and whether any of them has not ended yet ([blocked], as the backend says it).
  final bool blocked;
  final List<({String id, String title, bool done})> blockers;
  /// The tasks under it, in the backend's order.
  final List<({String id, String title, TaskStatus status, bool blocked, int done, int all})> children;
  /// 自动往下做 is on (a task with tasks under it); [integration]: its integration branch ('' when none yet), cut from
  /// [integrationBase]; [landing]: every task under it has ended and the branch waits to be taken in.
  final bool auto, landing;
  final String integration, integrationBase;
  /// The line that says what it waits for.
  String get waits {
    final open = blockers.where((item) => !item.done).map((item) => item.title).join('、');
    return open.isNotEmpty ? '被挡着：要等 $open' : blockers.isNotEmpty ? '等的任务都结束了' : '不用等别的任务';
  }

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

  /// Every target, in the order the dispatch sheet lists them for a task in [project], with its label:
  /// 领航, the accounts of the task's own project, the other projects' accounts, then conversations.
  List<({DispatchTarget target, String label})> forTask(String project) => [
        if (lead) (target: const LeadTarget(), label: '让领航安排'),
        for (final item in [...projects.where((item) => item.id == project), ...projects.where((item) => item.id != project)])
          for (final account in item.accounts) (target: AccountTarget(item.id, account), label: '${item.id} · $account'),
        for (final conversation in conversations) (target: ConversationTarget(conversation.id), label: '会话：${conversation.name}'),
      ];
}

/// What the task list shows: every task ([all]), those without a project ([none]), or one project's.
class TaskFilter {
  const TaskFilter._(this.project);
  static const all = TaskFilter._(null);
  static const none = TaskFilter._('');
  /// The tasks of [id]; '' is [none].
  const TaskFilter.project(String id) : project = id;
  /// null: every task.
  final String? project;
  bool matches(Task task) => project == null || task.project == project;
  /// The list's pill: 全部任务, 无项目 or 项目：name.
  String get label => switch (project) { null => '全部任务', '' => '无项目', final name => '项目：$name' };
  @override
  bool operator ==(Object other) => other is TaskFilter && other.project == project;
  @override
  int get hashCode => project.hashCode;
}

/// A project as the user reads it: '' is 无项目.
String projectName(String project) => project.isEmpty ? '无项目' : project;

/// Whether a search box's [query] picks [text]: a case-insensitive substring; an empty query picks everything.
bool matchesSearch(String text, String query) => text.toLowerCase().contains(query.trim().toLowerCase());

class TaskBoard {
  TaskBoard({required this.tasks, required this.targets, this.playbooks = const [], this.projects = const [], this.noProject = 0});
  factory TaskBoard.fromJson(Map<String, dynamic> json) => TaskBoard(
        tasks: parseList(json['tasks'], Task.fromJson), targets: TaskTargets.fromJson(asMap(json['targets'])), playbooks: parseList(json['playbooks'], Playbook.fromJson),
        projects: parseList(json['projects'], (item) => (id: _text(item['id']), tasks: _int(item['tasks']))), noProject: _int(json['noProject']));
  final List<Task> tasks;
  final TaskTargets targets;
  /// The 打法 a dispatch to an account or a conversation picks from, in the backend's order.
  final List<Playbook> playbooks;
  /// The project filter's list as the backend counted and ordered it (projects with tasks first, most first, then the rest by name).
  /// The App shows it as given; a change made here is counted at the next read.
  final List<({String id, int tasks})> projects;
  /// Tasks without a project, as the backend counted them.
  final int noProject;

  int count(TaskStatus status) => tasks.where((item) => item.status == status).length;

  /// The list's groups: 进行中, 待开始, 定时跑的 (every task a 定时 run made, whatever its status), then 结束.
  /// Each newest-updated first; [filter] narrows them to a project (or to none).
  List<TaskGroup> groups({TaskFilter filter = TaskFilter.all}) {
    final shown = tasks.where(filter.matches).toList()..sort((a, b) => b.updatedAt.compareTo(a.updatedAt));
    final own = shown.where((item) => !item.fromSchedule).toList();
    TaskGroup of(TaskStatus status) => TaskGroup(status: status, tasks: own.where((item) => item.status == status).toList());
    return [of(TaskStatus.doing), of(TaskStatus.todo), TaskGroup(status: null, tasks: shown.where((item) => item.fromSchedule).toList()..sort((a, b) => b.createdAt.compareTo(a.createdAt))), of(TaskStatus.done)];
  }

  Task? task(String id) => tasks.where((item) => item.id == id).firstOrNull;

  /// The board with [task] put in place of its old self (or first, when new).
  TaskBoard put(Task task) {
    final index = tasks.indexWhere((item) => item.id == task.id);
    return _with(index < 0 ? [task, ...tasks] : ([...tasks]..[index] = task));
  }

  TaskBoard without(String id) => _with(tasks.where((item) => item.id != id).toList());

  TaskBoard _with(List<Task> tasks) => TaskBoard(tasks: tasks, targets: targets, projects: projects, noProject: noProject);
}

/// A group of the task list: a status, or 定时跑的 ([status] null).
class TaskGroup {
  const TaskGroup({required this.status, required this.tasks});
  final TaskStatus? status;
  final List<Task> tasks;
  String get label => status?.label ?? '定时跑的';
  /// Folded until opened: 定时跑的 and 结束.
  bool get folded => status == null || status!.closed;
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

String _plainLine(String line) =>
    line.replaceFirst(RegExp(r'^\s*(#{1,6}\s+|>\s?|[-*+]\s+(\[[ xX]\]\s*)?|\d+[.)]\s+)'), '').replaceAll(RegExp(r'[`*]'), '').trim();

/// The first line of some Markdown as plain text, for a list row.
String firstLine(String markdown) => _plainLine(markdown.split('\n').firstWhere((item) => item.trim().isNotEmpty, orElse: () => ''));

/// Some Markdown as plain text, its non-empty lines kept: the folded preview of a long brief.
String plainLines(String markdown) => markdown.split('\n').map(_plainLine).where((line) => line.isNotEmpty).join('\n');

/// 「建于」 on a list card, the same rule as the desktop's: today the time, this year the month and day,
/// earlier the year too. Always the task's createdAt, never when it last changed.
String createdLabel(DateTime createdAt, {DateTime? now}) {
  final at = createdAt.toLocal(), today = (now ?? currentTime()).toLocal();
  String two(int value) => value.toString().padLeft(2, '0');
  if (at.year == today.year && at.month == today.month && at.day == today.day) return '建于 ${two(at.hour)}:${two(at.minute)}';
  if (at.year == today.year) return '建于 ${at.month}月${at.day}日';
  return '建于 ${at.year}年${at.month}月${at.day}日';
}
