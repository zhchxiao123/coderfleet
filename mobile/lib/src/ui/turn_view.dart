// One turn of a conversation: the user's message (and attachments), the answer
// as Markdown interleaved with tool calls (an Agent's own steps under it),
// approvals and questions, status, and time/copy/translate/fork once finished.
import 'dart:convert';
import 'dart:io';

// flutter_markdown_plus builds on this library; one Material keeps one theme.
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../backend.dart';
import '../models.dart';
import 'file_view.dart';
import 'streaming_answer.dart';
import 'sidebar.dart' show hasRail;
import 'theme.dart';
import '../clock.dart';

export 'file_view.dart' show Answer, saveDownloadedFile, saveSentFile, shareFile;

/// Fetches uploaded images once per path: a project's for the conversation view, 领航's when [projectId] is null.
class UploadCache {
  UploadCache(this.client, this.projectId);
  final BackendClient client;
  final String? projectId;
  final Map<String, Future<Uint8List>> _cache = {};
  /// One that could not be read is not kept: it is read again next time.
  Future<Uint8List> load(String path) => _cache.putIfAbsent(path, () => client.image(projectId, path).then(Uint8List.fromList).catchError((Object error) {
        _cache.remove(path);
        throw error;
      }));
  void seed(String path, Uint8List bytes) => _cache[path] = Future.value(bytes);
}

class TurnView extends StatefulWidget {
  const TurnView({super.key, required this.turn, required this.client, required this.images, required this.onChanged, this.canTranslate = false, this.onFork});
  final Turn turn;
  final BackendClient client;
  final UploadCache images;
  final VoidCallback onChanged;
  final bool canTranslate;
  /// Opens the conversation a fork created.
  final void Function(Conversation created)? onFork;
  @override
  State<TurnView> createState() => _TurnViewState();
}

class _TurnViewState extends State<TurnView> {
  /// Translated text per answer block (by its text), and whether the translation is showing.
  final Map<String, String> translations = {};
  bool showing = false, forking = false;
  ({int done, int total})? progress;
  String? translateFailure;

  Turn get turn => widget.turn;
  List<String> get texts => [for (final block in turn.blocks) if (block is TextBlock && block.text.trim().isNotEmpty) block.text];
  String get shown => (showing ? texts.map((item) => translations[item] ?? item) : texts).join('\n\n');

  Future<void> _translate() async {
    if (showing) { setState(() => showing = false); return; }
    final missing = texts.where((text) => !translations.containsKey(text)).toList();
    if (missing.isEmpty) { setState(() => showing = true); return; }
    setState(() { progress = (done: texts.length - missing.length, total: texts.length); translateFailure = null; });
    try {
      await Future.wait(missing.map((text) async {
        final translated = await widget.client.translate(text);
        translations[text] = translated;
        if (mounted) setState(() => progress = (done: progress!.done + 1, total: progress!.total));
      }));
      if (mounted) setState(() { showing = true; progress = null; });
    } on BackendError catch (error) {
      if (mounted) setState(() { progress = null; translateFailure = translateError(error.message); });
    }
  }

  Future<void> _fork() async {
    setState(() => forking = true);
    try {
      final created = await widget.client.fork(turn.conversationId, turn.id);
      if (!mounted) return;
      showMessage(context, '已从这里分叉：新对话接着这轮回答继续，项目文件是共享的');
      widget.onFork?.call(created);
    } on BackendError catch (error) {
      if (mounted) showMessage(context, error.message);
    } finally {
      if (mounted) setState(() => forking = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final children = <Widget>[turn.bySystem ? SystemLine(turn: turn) : UserMessage(text: turn.prompt, images: turn.images, cache: widget.images, time: turn.sentAt ?? turn.createdAt)];
    final permission = turn.permission;
    final group = <Tool>[];
    var trailingLiveCard = false;
    void flush({bool liveTail = false}) {
      if (group.isEmpty) return;
      final tools = [...group];
      final cardLive = liveTail && turn.active && permission == null;
      if (cardLive) trailingLiveCard = true;
      children.add(ToolGroup(key: ValueKey('tools-${tools.first.id}'), tools: tools, turn: turn, client: widget.client, liveTail: cardLive));
      group.clear();
    }

    if (progress != null || translateFailure != null) children.add(_translationStatus(palette));
    // The answer's words as shown, all of them: what 复制 under it and 复制整条 on a long press copy.
    final shown = this.shown;
    for (final (index, block) in turn.blocks.indexed) {
      switch (block) {
        case ToolBlock(:final id):
          final tool = turn.tool(id);
          if (tool != null && tool.parent.isEmpty) group.add(tool);
        case TextBlock(:final text):
          flush();
          if (text.trim().isNotEmpty) {
            // The block being written is the last one of a turn that still runs.
            final live = turn.active && index == turn.blocks.length - 1;
            final parts = answerParts(showing ? translations[text] ?? text : text, live: live);
            for (final (part, (text: piece, :file)) in parts.indexed) {
              children.add(file.isNotEmpty
                  ? SentFile(key: ValueKey('file-$index-$part'), path: file, turnId: turn.id, client: widget.client)
                  : WholeMessage(text: shown, child: StreamingAnswer(key: ValueKey(part == 0 ? 'answer-$index' : 'answer-$index-$part'), text: piece, live: live && part == parts.length - 1)));
            }
          }
        case UserBlock(:final text, images: final paths, :final at):
          flush();
          children.add(UserMessage(text: text, images: paths, cache: widget.images, label: '插话', time: at));
      }
    }
    flush(liveTail: true);
    if (permission != null && turn.active) {
      children.add(permission.questions != null
          ? QuestionCard(turn: turn, permission: permission, client: widget.client, onDone: widget.onChanged)
          : ApprovalCard(turn: turn, permission: permission, client: widget.client, onDone: widget.onChanged));
    }
    final hasRunningTool = turn.tools.any((tool) => tool.status == ToolStatus.running || tool.status == ToolStatus.waiting);
    final streamingText = turn.blocks.isNotEmpty && turn.blocks.last is TextBlock && (turn.blocks.last as TextBlock).text.trim().isNotEmpty;
    if (turn.active && permission == null && (turn.stopping || (!trailingLiveCard && !hasRunningTool && !streamingText))) {
      children.add(RunningStatus(stopping: turn.stopping, starting: turn.status == 'starting'));
    }
    if (turn.status == 'cancelled') children.add(_Note(icon: Icons.stop_circle_outlined, text: '已中断', color: palette.text3));
    if (turn.status == 'queued') children.add(_Note(icon: Icons.schedule, text: '在原服务里排队，还没有运行', color: palette.text3));
    if (turn.status == 'failed') {
      children.add(Container(
        margin: const EdgeInsets.only(top: 8), padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(color: palette.red.withValues(alpha: 0.08), borderRadius: BorderRadius.circular(12)),
        child: Text(turn.error.isEmpty ? '执行失败' : turn.error, style: TextStyle(color: palette.red, fontSize: 13.5)),
      ));
    }
    if (!turn.active && turn.status != 'queued') children.add(_actions(palette));
    return Opacity(
      opacity: turn.inherited ? 0.6 : 1,
      child: Padding(padding: const EdgeInsets.fromLTRB(16, 8, 16, 18), child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: children)),
    );
  }

  Widget _translationStatus(Palette palette) {
    final failure = translateFailure;
    final style = TextStyle(color: failure != null ? palette.red : palette.text3, fontSize: 12.5);
    return Padding(padding: const EdgeInsets.only(bottom: 8), child: Row(children: [
      if (failure == null) SizedBox(width: 11, height: 11, child: CircularProgressIndicator(strokeWidth: 1.5, color: palette.text3))
      else Icon(Icons.error_outline, size: 14, color: palette.red),
      const SizedBox(width: 7),
      Expanded(child: Text(failure == null
          ? '正在翻译成中文…${progress!.total > 1 ? ' ${progress!.done}/${progress!.total} 段' : ''}'
          : '翻译失败：$failure', style: style)),
      if (failure != null) InkWell(
        borderRadius: BorderRadius.circular(6),
        onTap: _translate,
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
          child: Text('重试', style: style.copyWith(color: palette.accent, fontWeight: FontWeight.w600)),
        ),
      ),
    ]));
  }

  /// Time and actions under a finished answer: copy, translate, fork (Claude).
  Widget _actions(Palette palette) {
    final text = shown;
    final time = turn.finishedAt ?? turn.createdAt;
    Widget action(IconData icon, String label, VoidCallback? onTap, {bool on = false}) => IconButton(
          icon: Icon(icon, size: 17, color: on ? palette.accent : palette.text3), tooltip: label, onPressed: onTap,
          visualDensity: VisualDensity.compact, constraints: const BoxConstraints(minWidth: 38, minHeight: 38), padding: EdgeInsets.zero);
    return Padding(padding: const EdgeInsets.only(top: 2), child: Row(children: [
      if (time != null) Padding(padding: const EdgeInsets.only(right: 4), child: Text(shortTime(time), style: TextStyle(color: palette.text3, fontSize: 12))),
      if (text.isNotEmpty) action(Icons.copy_rounded, '复制', () async {
        await Clipboard.setData(ClipboardData(text: text));
        if (mounted) showMessage(context, '已复制');
      }),
      if (text.isNotEmpty && widget.canTranslate) action(Icons.translate, showing ? '显示原文' : '翻译成中文', progress == null ? _translate : null, on: showing),
      if (turn.forkable && widget.onFork != null) action(Icons.call_split, '从这里分叉', forking ? null : _fork),
    ]));
  }
}

/// A translation failure in plain words; the provider's text only when nothing better fits.
String translateError(String raw) {
  final status = int.tryParse(RegExp(r'上游返回 (\d{3})').firstMatch(raw)?.group(1) ?? '') ?? 0;
  if (status == 401 || status == 403) return 'API Key 无效或没有权限，请在电脑上检查 设置 → 模型';
  if (status == 404) return '找不到这个模型或接口地址，请在电脑上检查 设置 → 模型';
  if (status == 429) return '模型的调用次数或额度用完了，稍后再试';
  if (status >= 500) return '模型服务暂时出错（$status），稍后再试';
  if (raw.contains('超时')) return '连接模型超时，检查网络或出站代理';
  return raw.length > 160 ? '${raw.substring(0, 160)}…' : raw;
}

/// Today: 14:05; this year: 11月3日 14:05; older: 2025年11月3日.
String shortTime(DateTime time, {DateTime? now}) {
  final local = wallTime(time), today = wallTime(now ?? currentTime());
  String two(int value) => value.toString().padLeft(2, '0');
  final hhmm = '${two(local.hour)}:${two(local.minute)}';
  if (local.year == today.year && local.month == today.month && local.day == today.day) return hhmm;
  if (local.year == today.year) return '${local.month}月${local.day}日 $hhmm';
  return '${local.year}年${local.month}月${local.day}日';
}

/// A message's own time, on a line under it, outside any bubble: the user's on their side (in [UserMessage]), a reply's on its side.
/// As [shortTime] stamps it, never cut or wrapped; the desktop's CF.messageTime. A message without a time has none (nothing is made up).
class MessageTime extends StatelessWidget {
  const MessageTime(this.time, {super.key});
  final DateTime time;
  @override
  Widget build(BuildContext context) => Text(shortTime(time), key: const ValueKey('messageTime'), maxLines: 1, softWrap: false,
      style: TextStyle(color: context.palette.text3, fontSize: 11.5, fontFeatures: const [FontFeature.tabularFigures()]));
}

final _sendMarker = RegExp(r'<!--\s*CF_SEND:\s*([^>]+?)\s*-->');
final _quotedCode = RegExp(r'```[\s\S]*?(?:```|$)|`[^`\n]*`');
/// A file name has a letter or digit; `…` or `...` in a marker is the agent talking about markers.
final _namedFile = RegExp(r'[\p{L}\p{N}]', unicode: true);

/// Answer text cut at the agent's file markers, <!-- CF_SEND: path -->, as the desktop App
/// shows them: each piece is Markdown (`text`) or a file to save (`file`, relative to the
/// project). A marker quoted in code is text. One whose last path segment has no letter or digit
/// (`<!-- CF_SEND: … -->`) is the agent talking about markers: it is shown as code, since Markdown
/// would hide it and the rest of its line. While [live], a marker still being written is held back.
List<({String text, String file})> answerParts(String text, {bool live = false}) {
  if (!text.contains('CF_SEND')) return [(text: text, file: '')];
  final code = _quotedCode.allMatches(text).toList();
  bool quoted(int index) => code.any((match) => index >= match.start && index < match.end);
  final parts = <({String text, String file})>[];
  final before = StringBuffer();
  var last = 0;
  for (final match in _sendMarker.allMatches(text)) {
    if (quoted(match.start)) continue;
    before.write(text.substring(last, match.start));
    last = match.end;
    if (!_namedFile.hasMatch(match.group(1)!.trim().split('/').last)) {
      before.write('`${match.group(0)}`');
      continue;
    }
    if (before.toString().trim().isNotEmpty) parts.add((text: before.toString(), file: ''));
    before.clear();
    parts.add((text: '', file: match.group(1)!.trim().replaceFirst(RegExp(r'^/workspace/'), '').replaceFirst(RegExp(r'^\./'), '')));
  }
  var rest = text.substring(last);
  final open = rest.lastIndexOf('<!--');
  if (live && open >= 0 && !rest.substring(open).contains('-->') && !quoted(last + open)) rest = rest.substring(0, open);
  rest = '$before$rest';
  if (rest.trim().isNotEmpty || parts.isEmpty) parts.add((text: rest, file: ''));
  return parts;
}

/// A file the agent sent in its answer: its name and path, a tap that shows it (as the App's file panel does), and a button that saves it.
class SentFile extends StatefulWidget {
  const SentFile({super.key, required this.path, required this.turnId, required this.client});
  final String path, turnId;
  final BackendClient client;
  @override
  State<SentFile> createState() => _SentFileState();
}

class _SentFileState extends State<SentFile> {
  bool busy = false;
  bool exporting = false;
  DownloadProgress? progress;
  DownloadCancelToken? _cancel;

  @override
  void dispose() {
    _cancel?.cancel();
    super.dispose();
  }

  Future<void> _save() async {
    final token = DownloadCancelToken();
    setState(() {
      busy = true;
      exporting = false;
      progress = null;
      _cancel = token;
    });
    File? downloaded;
    try {
      if (useLegacyByteSaveForTest) {
        final file = await widget.client.sentFile(widget.turnId, widget.path);
        final saved = await saveSentFile(file.name, file.bytes);
        if (mounted && saved) showMessage(context, '已保存 ${file.name}');
      } else {
        final result = await widget.client.downloadSentFile(
          widget.turnId,
          widget.path,
          onProgress: (next) {
            if (mounted && _cancel == token) setState(() => progress = next);
          },
          cancel: token,
        );
        downloaded = result.file;
        if (!mounted || token.isCanceled) return;
        setState(() => exporting = true);
        final saved = await saveDownloadedFile(result.name, result.file);
        if (mounted && saved) showMessage(context, '已保存 ${result.name}');
      }
    } on DownloadCanceledException {
      if (mounted) showMessage(context, '已取消下载');
    } on BackendError catch (error) {
      if (mounted) showMessage(context, error.message);
    } catch (_) {
      if (mounted) showMessage(context, '保存失败');
    } finally {
      if (downloaded != null) await cleanupDownloadedFile(downloaded);
      if (mounted) {
        setState(() {
          busy = false;
          exporting = false;
          progress = null;
          if (_cancel == token) _cancel = null;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final detail = busy ? (exporting ? '正在保存…' : formatDownloadProgress(progress, compact: true)) : widget.path;
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Align(
        alignment: Alignment.centerLeft,
        child: FileChip(
          name: widget.path.split('/').last, detail: detail, maxWidth: 320,
          showProgress: busy, progress: exporting ? null : progress?.fraction,
          onTap: () => openFile(
            context,
            name: widget.path.split('/').last,
            load: () => widget.client.sentFilePreview(widget.turnId, widget.path),
            read: () => widget.client.sentFile(widget.turnId, widget.path),
            download: (onProgress, cancel) => widget.client.downloadSentFile(widget.turnId, widget.path, onProgress: onProgress, cancel: cancel),
          ),
          trailing: IconButton(
            tooltip: busy && !exporting ? '取消下载' : '下载',
            onPressed: busy ? (exporting ? null : () => _cancel?.cancel()) : _save,
            visualDensity: VisualDensity.compact,
            icon: busy
                ? SizedBox(
                    width: 20,
                    height: 20,
                    child: Stack(
                      alignment: Alignment.center,
                      children: [
                        CircularProgressIndicator(value: exporting ? null : progress?.fraction, strokeWidth: 2, color: palette.accent),
                        if (!exporting) Icon(Icons.close_rounded, size: 11, color: palette.text2),
                      ],
                    ),
                  )
                : Icon(Icons.download_rounded, size: 20, color: palette.accent),
          ),
        ),
      ),
    );
  }
}

/// A non-image attachment: an icon with the extension, the name and the size (or [detail]); [trailing] is its action.
class FileChip extends StatelessWidget {
  const FileChip({super.key, required this.name, this.size, this.detail, this.trailing, this.onTap, this.height = 52, this.maxWidth = 240, this.showProgress = false, this.progress});
  final String name;
  /// Opens the file (a preview to save it from); none on a file still being written.
  final VoidCallback? onTap;
  final int? size;
  final String? detail;
  final Widget? trailing;
  final double height, maxWidth;
  final bool showProgress;
  final double? progress;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final extension = RegExp(r'\.([A-Za-z0-9]{1,6})$').firstMatch(name)?.group(1)?.toUpperCase() ?? '';
    final row = Padding(
      padding: EdgeInsets.only(left: 10, right: trailing == null ? 10 : 2),
      child: Row(mainAxisSize: MainAxisSize.min, children: [
        Container(width: 30, height: 34, alignment: Alignment.center,
            decoration: BoxDecoration(color: palette.accent.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(6)),
            child: Text(extension.isEmpty ? '文件' : extension, maxLines: 1, style: TextStyle(color: palette.accent, fontSize: 9.5, fontWeight: FontWeight.w700))),
        const SizedBox(width: 8),
        Flexible(child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(name, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.text, fontSize: 13, fontWeight: FontWeight.w500)),
          if (size != null || detail != null)
            Text(detail ?? humanSize(size!), maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.text3, fontSize: 11.5)),
        ])),
        if (trailing != null) Padding(padding: const EdgeInsets.only(left: 4), child: trailing),
      ]),
    );
    final chip = Container(
      height: height, constraints: BoxConstraints(maxWidth: maxWidth),
      decoration: BoxDecoration(color: palette.surface, borderRadius: BorderRadius.circular(12), border: Border.all(color: palette.line)),
      clipBehavior: Clip.antiAlias,
      child: showProgress
          ? Stack(alignment: Alignment.centerLeft, children: [
              row,
              Positioned(left: 0, right: 0, bottom: 0, child: LinearProgressIndicator(value: progress, minHeight: 2.5, backgroundColor: Colors.transparent, color: palette.accent)),
            ])
          : row,
    );
    return onTap == null ? chip : Semantics(button: true, label: '预览 $name', child: GestureDetector(behavior: HitTestBehavior.opaque, onTap: onTap, child: chip));
  }
}

String humanSize(int size) => formatByteSize(size);

class UserMessage extends StatelessWidget {
  const UserMessage({super.key, required this.text, required this.images, required this.cache, this.label, this.time, this.footer, this.bubbleBorder});
  final String text;
  final List<String> images;
  final UploadCache cache;
  /// The line above the message: what it is (插话); none on an ordinary message.
  final String? label;
  /// When it was sent: on a line under it, on the right (at the end of [footer] when it has one); none without a time.
  final DateTime? time;
  /// A line of this message's own right under its bubble, outside it (which card an answer answers); none on an ordinary message.
  final Widget? footer;
  /// Optional hairline outline on the bubble (e.g. soft-card dark mode where surface and canvas are close).
  final BoxBorder? bubbleBorder;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final phone = !hasRail(context);
    final tones = PhoneTones.of(context);
    return Padding(
      padding: EdgeInsets.only(bottom: phone ? 16 : 10),
      child: Column(crossAxisAlignment: CrossAxisAlignment.end, children: [
        if (label != null) Padding(padding: const EdgeInsets.only(bottom: 4), child: Text(label!, style: TextStyle(color: palette.text3, fontSize: 11.5))),
        if (images.isNotEmpty)
          Padding(padding: const EdgeInsets.only(bottom: 6), child: Wrap(alignment: WrapAlignment.end, spacing: 6, runSpacing: 6, children: [
            for (final path in images)
              isImageUpload(path)
                  ? Thumb(path: path, cache: cache, size: images.where(isImageUpload).length == 1 ? 180 : 96)
                  : FileChip(name: uploadName(path), onTap: () => openUpload(context, cache.client, cache.projectId, path)),
          ])),
        // The words; a long press selects some and offers 复制整条 too. The button that copies them whole goes right of the time under
        // them (as under an answer); a message without a time has it beside the bubble, on its left.
        if (text.isNotEmpty)
          LayoutBuilder(builder: (_, box) => Row(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.end, children: [
            if (time == null) CopyButton(text: text),
            ConstrainedBox(
              constraints: BoxConstraints(maxWidth: box.maxWidth * .8),
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 9),
                decoration: BoxDecoration(
                  color: !phone ? palette.fill : tones.ios ? tones.bar : tones.selection,
                  borderRadius: !phone ? BorderRadius.circular(18) : BorderRadius.only(topLeft: const Radius.circular(22), topRight: const Radius.circular(22),
                    bottomLeft: const Radius.circular(22), bottomRight: Radius.circular(phone && !tones.ios ? 6 : 20)),
                  border: bubbleBorder),
                child: SelectableText(text, style: TextStyle(fontSize: 15.5, height: 1.5, color: palette.text),
                    contextMenuBuilder: (context, state) => copyMenu(context, state, text)),
              ),
            ),
          ])),
        if (footer != null)
          // The time at the line's end: the line gives way (its name is cut), the time never.
          Row(mainAxisSize: MainAxisSize.min, children: [
            Flexible(child: footer!),
            if (time != null) Padding(padding: EdgeInsets.only(right: text.isEmpty ? 14 : 4), child: MessageTime(time!)),
            if (time != null && text.isNotEmpty) Padding(padding: const EdgeInsets.only(right: 6), child: CopyButton(text: text, inLine: true)),
          ])
        else if (time != null)
          Padding(padding: const EdgeInsets.only(top: 3, right: 6), child: Row(mainAxisSize: MainAxisSize.min, children: [
            MessageTime(time!),
            if (text.isNotEmpty) Padding(padding: const EdgeInsets.only(left: 2), child: CopyButton(text: text, inLine: true)),
          ])),
      ]),
    );
  }
}

/// An uploaded image: tap for full screen. One that cannot be read shows a broken image; a tap says so and reads it again.
class Thumb extends StatefulWidget {
  const Thumb({super.key, required this.path, required this.cache, this.size = 96});
  final String path;
  final UploadCache cache;
  final double size;
  @override
  State<Thumb> createState() => _ThumbState();
}

class _ThumbState extends State<Thumb> {
  late Future<Uint8List> image = _load();

  /// The image read now; a failure is shown by the FutureBuilder, also when it comes before the next frame listens.
  Future<Uint8List> _load() => widget.cache.load(widget.path)..ignore();

  @override
  void didUpdateWidget(Thumb old) {
    super.didUpdateWidget(old);
    if (old.path != widget.path || old.cache != widget.cache) image = _load();
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final size = widget.size;
    return FutureBuilder<Uint8List>(
      future: image,
      builder: (context, snapshot) => GestureDetector(
        onTap: snapshot.hasData
            ? () => openImage(context, snapshot.data!, name: uploadName(widget.path))
            : snapshot.hasError
                ? () {
                    final error = snapshot.error;
                    showMessage(context, '这张图片读不出来${error is BackendError ? '：${error.message}' : ''}，正在重试');
                    setState(() { image = _load(); });
                  }
                : null,
        child: ClipRRect(
          borderRadius: BorderRadius.circular(12),
          child: Container(
            width: size, height: size, color: palette.fill,
            child: snapshot.hasData
                ? Image.memory(snapshot.data!, fit: BoxFit.cover, gaplessPlayback: true)
                : Icon(snapshot.hasError ? Icons.broken_image_outlined : Icons.image_outlined, color: palette.text3),
          ),
        ),
      ),
    );
  }
}

const _toolLabels = {
  ToolStatus.running: '运行中', ToolStatus.waiting: '等你确认', ToolStatus.completed: '完成', ToolStatus.failed: '失败',
  ToolStatus.denied: '已拒绝', ToolStatus.interrupted: '已中断', ToolStatus.unknown: '没有返回结果',
};

const _toolVerbs = {
  ToolKind.read: '读取',
  ToolKind.search: '搜索',
  ToolKind.edit: '修改',
  ToolKind.command: '运行',
  ToolKind.web: '联网',
  ToolKind.agent: '子任务',
  ToolKind.other: '工具',
};

/// Human-readable semantic summary for a group of process tools (Cursor-style).
String summarizeProcessTools(List<Tool> tools) {
  var reads = 0, searches = 0, commands = 0, webs = 0, agents = 0, edits = 0, others = 0;
  for (final tool in tools) {
    switch (tool.kind) {
      case ToolKind.read: reads += 1;
      case ToolKind.search: searches += 1;
      case ToolKind.command: commands += 1;
      case ToolKind.web: webs += 1;
      case ToolKind.agent: agents += 1;
      case ToolKind.edit: edits += 1;
      case ToolKind.other: others += 1;
    }
  }
  final parts = <String>[
    if (reads > 0) '查阅 $reads 个文件',
    if (searches > 0) '$searches 次搜索',
    if (commands > 0) '运行 $commands 条命令',
    if (webs > 0) '$webs 次联网',
    if (agents > 0) '$agents 个子任务',
    if (edits > 0) '修改 $edits 个文件',
    if (others > 0) '$others 个工具',
  ];
  return parts.isEmpty ? '执行了 ${tools.length} 步' : parts.join(' · ');
}

({String name, String dir}) _splitPath(String path) {
  final clean = path.trim().replaceFirst(RegExp(r'^/workspace/'), '').replaceFirst(RegExp(r'^\./'), '');
  final slash = clean.lastIndexOf('/');
  if (slash <= 0 || slash == clean.length - 1) return (name: clean, dir: '');
  final name = clean.substring(slash + 1);
  final rawDir = clean.substring(0, slash);
  if (rawDir.length <= 16) return (name: name, dir: rawDir);
  final segments = rawDir.split('/');
  final shortDir = segments.length >= 2 ? '…/${segments[segments.length - 2]}/${segments.last}' : '…/$rawDir';
  return (name: name, dir: shortDir);
}

class _EditedFile {
  _EditedFile({required this.path, required this.tool, required this.added, required this.removed, required this.running});
  final String path;
  final Tool tool;
  final int added, removed;
  final bool running;
}

/// Cursor-style grouped process card (bounded live window while running, compact scrollable card when expanded)
/// paired with an independent edited-files Diff summary card below it.
class ToolGroup extends StatefulWidget {
  const ToolGroup({super.key, required this.tools, required this.turn, required this.client, this.liveTail = false});
  final List<Tool> tools;
  final Turn turn;
  final BackendClient client;
  /// True when this group is the active tail of a running turn: keeps its bounded live window open
  /// across brief thinking gaps between consecutive tools so the chat list never bounces up and down.
  final bool liveTail;
  @override
  State<ToolGroup> createState() => _ToolGroupState();
}

class _ToolGroupState extends State<ToolGroup> {
  bool open = false;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final processTools = <Tool>[];
    final editsByPath = <String, _EditedFile>{};

    for (final tool in widget.tools) {
      final hasChildren = widget.turn.children(tool.id).isNotEmpty;
      final isFileEdit = tool.kind == ToolKind.edit && tool.target.isNotEmpty && !hasChildren &&
          tool.status != ToolStatus.failed && tool.status != ToolStatus.waiting && tool.status != ToolStatus.denied;
      if (isFileEdit) {
        final path = tool.target;
        final prev = editsByPath[path];
        if (prev == null) {
          editsByPath[path] = _EditedFile(
            path: path, tool: tool, added: tool.added ?? 0, removed: tool.removed ?? 0, running: !tool.settled,
          );
        } else {
          editsByPath[path] = _EditedFile(
            path: path,
            // Prefer the edit with more diff lines when tapping to inspect.
            tool: ((tool.added ?? 0) + (tool.removed ?? 0)) > ((prev.tool.added ?? 0) + (prev.tool.removed ?? 0)) ? tool : prev.tool,
            added: prev.added + (tool.added ?? 0),
            removed: prev.removed + (tool.removed ?? 0),
            running: prev.running || !tool.settled,
          );
        }
      } else {
        processTools.add(tool);
      }
    }

    final edits = editsByPath.values.toList();
    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        if (processTools.isNotEmpty) _processCard(context, palette, processTools),
        if (processTools.isNotEmpty && edits.isNotEmpty) const SizedBox(height: 7),
        if (edits.isNotEmpty) _diffCard(context, palette, edits),
      ]),
    );
  }

  Widget _processCard(BuildContext context, Palette palette, List<Tool> tools) {
    final running = tools.any((t) => t.status == ToolStatus.running);
    final waiting = tools.any((t) => t.status == ToolStatus.waiting);
    final thinkingGap = widget.liveTail && !running && !waiting;
    final showLiveWindow = (!open) && (running || waiting || thinkingGap);
    final failed = tools.where((t) => t.status == ToolStatus.failed).length;
    final done = tools.where((t) => t.settled).length;
    final headText = running || waiting
        ? (done > 0 ? '执行中 · 已完成 $done 步' : '正在执行…')
        : thinkingGap
            ? '思考中… · 已完成 $done 步'
            : summarizeProcessTools(tools);

    final liveTools = <Tool>[];
    if (showLiveWindow) {
      // Show any waiting approval + up to the 3 most recent steps so running turns stay rock-steady in height.
      for (final tool in tools) {
        if (tool.status == ToolStatus.waiting && !liveTools.contains(tool)) liveTools.add(tool);
      }
      final tail = tools.length > 3 ? tools.sublist(tools.length - 3) : tools;
      for (final tool in tail) {
        if (!liveTools.contains(tool)) liveTools.add(tool);
      }
    }

    final reducedMotion = MediaQuery.maybeDisableAnimationsOf(context) ?? false;
    final Widget body;
    if (open) {
      body = Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Divider(height: 0.5, thickness: 0.5, color: palette.line),
        ConstrainedBox(
          constraints: const BoxConstraints(maxHeight: 264),
          child: SingleChildScrollView(
            padding: const EdgeInsets.fromLTRB(6, 5, 6, 6),
            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              for (final tool in tools)
                ToolRow(key: ValueKey(tool.id), tool: tool, turn: widget.turn, client: widget.client),
            ]),
          ),
        ),
      ]);
    } else if (showLiveWindow && liveTools.isNotEmpty) {
      body = Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Divider(height: 0.5, thickness: 0.5, color: palette.line),
        Padding(
          padding: const EdgeInsets.fromLTRB(6, 5, 6, 6),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            for (final tool in liveTools)
              ToolRow(key: ValueKey('live-${tool.id}'), tool: tool, turn: widget.turn, client: widget.client, highlight: tool.status == ToolStatus.running),
          ]),
        ),
      ]);
    } else {
      body = const SizedBox.shrink();
    }

    return Container(
      decoration: BoxDecoration(
        color: palette.surface,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: palette.line, width: 0.8),
      ),
      clipBehavior: Clip.antiAlias,
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        InkWell(
          onTap: () => setState(() => open = !open),
          child: ConstrainedBox(
            constraints: const BoxConstraints(minHeight: 38),
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
              child: Row(children: [
                _headerIcon(palette, running: running, waiting: waiting, thinking: thinkingGap, failed: failed > 0),
                const SizedBox(width: 8),
                Expanded(child: Text(
                  headText,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(color: (running || waiting) ? palette.text : palette.text2, fontSize: 13, fontWeight: FontWeight.w500),
                )),
                if (waiting) Padding(padding: const EdgeInsets.only(left: 6), child: _Pill(text: '等你确认', color: palette.amber))
                else if (running) Padding(padding: const EdgeInsets.only(left: 6), child: _Pill(text: '运行中', color: palette.accent))
                else if (failed > 0) Padding(padding: const EdgeInsets.only(left: 6), child: _Pill(text: '$failed 个失败', color: palette.red)),
                if (running || waiting || thinkingGap)
                  Padding(
                    padding: const EdgeInsets.only(left: 6),
                    child: Text('${tools.length} 步', style: TextStyle(color: palette.text3, fontSize: 11.5, fontFeatures: const [FontFeature.tabularFigures()])),
                  ),
                const SizedBox(width: 4),
                Icon(open ? Icons.expand_less : Icons.expand_more, size: 17, color: palette.text3),
              ]),
            ),
          ),
        ),
        AnimatedSize(
          duration: reducedMotion ? Duration.zero : const Duration(milliseconds: 200),
          curve: Curves.easeOutCubic,
          alignment: Alignment.topCenter,
          child: body,
        ),
      ]),
    );
  }

  Widget _headerIcon(Palette palette, {required bool running, required bool waiting, required bool thinking, required bool failed}) {
    if (running) return const ToolGlyph(status: ToolStatus.running);
    if (waiting) return const ToolGlyph(status: ToolStatus.waiting);
    if (thinking) return SizedBox(width: 15, height: 15, child: Padding(padding: const EdgeInsets.all(2), child: CircularProgressIndicator(strokeWidth: 1.5, color: palette.text3)));
    if (failed) return const ToolGlyph(status: ToolStatus.failed);
    return const ToolGlyph(status: ToolStatus.completed);
  }

  Widget _diffCard(BuildContext context, Palette palette, List<_EditedFile> edits) {
    final anyRunning = edits.any((item) => item.running);
    final totalAdded = edits.fold(0, (sum, item) => sum + item.added);
    final totalRemoved = edits.fold(0, (sum, item) => sum + item.removed);
    final baseCounts = <String, int>{};
    for (final item in edits) {
      final base = _splitPath(item.path).name;
      baseCounts[base] = (baseCounts[base] ?? 0) + 1;
    }
    return Container(
      decoration: BoxDecoration(
        color: palette.surface,
        borderRadius: BorderRadius.circular(13),
        border: Border.all(color: palette.line, width: 0.8),
      ),
      clipBehavior: Clip.antiAlias,
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 8, 12, 4),
          child: Row(children: [
            ToolGlyph(status: anyRunning ? ToolStatus.running : ToolStatus.completed),
            const SizedBox(width: 8),
            Expanded(child: Text(
              anyRunning ? '正在修改 ${edits.length} 个文件' : '修改了 ${edits.length} 个文件',
              style: TextStyle(color: anyRunning ? palette.text : palette.text2, fontSize: 12.5, fontWeight: FontWeight.w600),
            )),
            if (anyRunning) Padding(padding: const EdgeInsets.only(right: 6), child: _Pill(text: '运行中', color: palette.accent)),
            if (totalAdded > 0 || totalRemoved > 0) _DiffStat(added: totalAdded, removed: totalRemoved),
          ]),
        ),
        Padding(
          padding: const EdgeInsets.fromLTRB(6, 0, 6, 5),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            for (final item in edits) _diffFileRow(context, palette, item, showDir: (baseCounts[_splitPath(item.path).name] ?? 0) > 1),
          ]),
        ),
      ]),
    );
  }

  Widget _diffFileRow(BuildContext context, Palette palette, _EditedFile item, {required bool showDir}) {
    final split = _splitPath(item.path);
    return InkWell(
      borderRadius: BorderRadius.circular(8),
      onTap: () => showModalBottomSheet<void>(context: context, isScrollControlled: true, builder: (_) => ToolSheet(tool: item.tool, turn: widget.turn, client: widget.client)),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 5),
        child: Row(children: [
          ToolGlyph(status: item.running ? ToolStatus.running : ToolStatus.completed),
          const SizedBox(width: 7),
          Expanded(
            child: Row(children: [
              Flexible(
                child: Text(
                  split.name,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: mono.copyWith(color: palette.text, fontSize: 12, fontWeight: FontWeight.w500),
                ),
              ),
              if (showDir && split.dir.isNotEmpty) ...[
                const SizedBox(width: 6),
                Flexible(
                  child: Text(
                    split.dir,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: mono.copyWith(color: palette.text3, fontSize: 11),
                  ),
                ),
              ],
            ]),
          ),
          const SizedBox(width: 8),
          if (item.running)
            _Pill(text: '运行中', color: palette.accent)
          else if (item.added > 0 || item.removed > 0)
            _DiffStat(added: item.added, removed: item.removed),
          const SizedBox(width: 4),
          Icon(Icons.chevron_right_rounded, size: 15, color: palette.text3.withValues(alpha: 0.7)),
        ]),
      ),
    );
  }
}

class _DiffStat extends StatelessWidget {
  const _DiffStat({required this.added, required this.removed});
  final int added, removed;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return Row(mainAxisSize: MainAxisSize.min, children: [
      if (added > 0) Text('+$added', style: mono.copyWith(color: palette.green, fontSize: 11, fontWeight: FontWeight.w600)),
      if (added > 0 && removed > 0) const SizedBox(width: 4),
      if (removed > 0) Text('-$removed', style: mono.copyWith(color: palette.red, fontSize: 11, fontWeight: FontWeight.w600)),
    ]);
  }
}

class ToolGlyph extends StatelessWidget {
  const ToolGlyph({super.key, required this.status});
  final ToolStatus status;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return SizedBox(width: 15, height: 15, child: switch (status) {
      ToolStatus.running => Padding(padding: const EdgeInsets.all(1.5), child: CircularProgressIndicator(strokeWidth: 1.6, color: palette.accent)),
      ToolStatus.waiting => Center(child: Container(width: 8, height: 8, decoration: BoxDecoration(color: palette.amber, shape: BoxShape.circle))),
      ToolStatus.completed => Icon(Icons.check_rounded, size: 14, color: palette.green),
      ToolStatus.failed => Container(decoration: BoxDecoration(color: palette.red, shape: BoxShape.circle), child: const Icon(Icons.close, size: 10.5, color: Colors.white)),
      ToolStatus.denied => Icon(Icons.block, size: 14, color: palette.text3),
      ToolStatus.interrupted => Icon(Icons.stop, size: 14, color: palette.text3),
      ToolStatus.unknown => Icon(Icons.remove, size: 14, color: palette.text3),
    });
  }
}

class _Pill extends StatelessWidget {
  const _Pill({required this.text, required this.color});
  final String text;
  final Color color;
  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 6.5, vertical: 1.5),
        decoration: BoxDecoration(color: color.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(5.5)),
        child: Text(text, style: TextStyle(color: color, fontSize: 10.5, fontWeight: FontWeight.w600)),
      );
}

/// A read-only step uses the same labels and glyphs without fetching inputs or outputs.
class ProgressToolRow extends StatelessWidget {
  const ProgressToolRow({super.key, required this.tool, this.target = ''});
  final Tool tool;
  /// What the call was on, by name ([LeadStep.target]).
  final String target;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 5),
      child: Row(children: [
        ToolGlyph(status: tool.status),
        const SizedBox(width: 8),
        Flexible(child: Text.rich(TextSpan(children: [
          TextSpan(text: tool.title, style: TextStyle(color: palette.text2, fontWeight: FontWeight.w500)),
          if (target.isNotEmpty) TextSpan(text: '  $target', style: TextStyle(color: palette.text3, fontSize: 13)),
        ]), maxLines: 2, overflow: TextOverflow.ellipsis)),
        const SizedBox(width: 6),
        _Pill(text: _toolLabels[tool.status]!, color: switch (tool.status) {
          ToolStatus.running => palette.accent,
          ToolStatus.completed => palette.green,
          ToolStatus.failed => palette.red,
          _ => palette.text3,
        }),
      ]),
    );
  }
}

class ToolRow extends StatefulWidget {
  const ToolRow({super.key, required this.tool, required this.turn, required this.client, this.highlight = false});
  final Tool tool;
  final Turn turn;
  final BackendClient client;
  final bool highlight;
  @override
  State<ToolRow> createState() => _ToolRowState();
}

class _ToolRowState extends State<ToolRow> {
  bool unfolded = false;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final tool = widget.tool;
    final struck = tool.status == ToolStatus.denied || tool.status == ToolStatus.interrupted;
    final failed = tool.status == ToolStatus.failed;
    final pillColor = switch (tool.status) {
      ToolStatus.running => palette.accent,
      ToolStatus.waiting => palette.amber,
      ToolStatus.failed => palette.red,
      _ => palette.text3,
    };
    final isFile = tool.kind == ToolKind.read || tool.kind == ToolKind.edit;
    final isMono = tool.kind == ToolKind.command || tool.kind == ToolKind.search;
    final split = isFile ? _splitPath(tool.target) : (name: tool.target.isNotEmpty ? tool.target : tool.title, dir: '');
    final verb = _toolVerbs[tool.kind] ?? '工具';

    final rowBg = failed
        ? palette.red.withValues(alpha: 0.08)
        : widget.highlight
            ? palette.accent.withValues(alpha: 0.08)
            : Colors.transparent;

    final row = Material(
      color: rowBg,
      borderRadius: BorderRadius.circular(8),
      child: InkWell(
        borderRadius: BorderRadius.circular(8),
        onTap: () => showModalBottomSheet<void>(context: context, isScrollControlled: true, builder: (_) => ToolSheet(tool: tool, turn: widget.turn, client: widget.client)),
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: 30),
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 4),
            child: Row(children: [
            ToolGlyph(status: tool.status),
            const SizedBox(width: 7),
            Text(verb, style: TextStyle(color: failed ? palette.red : palette.text3, fontSize: 12, fontWeight: FontWeight.w500)),
            const SizedBox(width: 6),
            Expanded(
              child: Text(
                split.name,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: (isMono ? mono.copyWith(fontSize: 11.8) : const TextStyle(fontSize: 12.5)).copyWith(
                  color: failed ? palette.red : struck ? palette.text3 : tool.status == ToolStatus.running ? palette.text : palette.text2,
                  fontWeight: FontWeight.w500,
                  decoration: struck ? TextDecoration.lineThrough : null,
                ),
              ),
            ),
            if (split.dir.isNotEmpty) ...[
              const SizedBox(width: 6),
              ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 92),
                child: Text(
                  split.dir,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: mono.copyWith(color: palette.text3.withValues(alpha: 0.78), fontSize: 11),
                ),
              ),
            ],
            if (tool.status != ToolStatus.completed)
              Padding(padding: const EdgeInsets.only(left: 6), child: _Pill(text: _toolLabels[tool.status]!, color: pillColor))
            else
              Padding(padding: const EdgeInsets.only(left: 4), child: Icon(Icons.chevron_right_rounded, size: 15, color: palette.text3.withValues(alpha: 0.65))),
          ]),
        ),
      ),
    ),
    );
    // An Agent call's own steps, indented under it: the latest few while it runs, folded once it is done.
    final children = widget.turn.children(tool.id);
    if (children.isEmpty) return row;
    final running = !tool.settled;
    final childFailed = children.where((item) => item.status == ToolStatus.failed).length;
    final shown = unfolded ? children : running ? children.sublist(children.length > 5 ? children.length - 5 : 0) : <Tool>[];
    final label = unfolded ? '收起子步骤'
        : running ? (children.length > shown.length ? '前面还有 ${children.length - shown.length} 步' : '')
            : '${children.length} 个子步骤${childFailed > 0 ? ' · $childFailed 个失败' : ''}';
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      row,
      Container(
        margin: const EdgeInsets.only(left: 13), padding: const EdgeInsets.only(left: 10),
        decoration: BoxDecoration(border: Border(left: BorderSide(color: palette.line, width: 1.5))),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          if (label.isNotEmpty) InkWell(
            borderRadius: BorderRadius.circular(8),
            onTap: () => setState(() => unfolded = !unfolded),
            child: Padding(padding: const EdgeInsets.symmetric(vertical: 4), child: Row(children: [
              Text(label, style: TextStyle(color: palette.text3, fontSize: 12)),
              Icon(unfolded ? Icons.expand_less : Icons.expand_more, size: 15, color: palette.text3),
            ])),
          ),
          for (final item in shown) ToolRow(key: ValueKey(item.id), tool: item, turn: widget.turn, client: widget.client),
        ]),
      ),
    ]);
  }
}

/// In place of a user bubble: a turn the service started itself, said as on the desktop (job.js systemLine). Turns of
/// older versions (`review-feedback`, a `checkRound`) still show, as a plain line.
class SystemLine extends StatelessWidget {
  const SystemLine({super.key, required this.turn});
  final Turn turn;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    // 统一交付: the merge decided on the task, of one commit into one target (jobs.ts deliveryPrompt).
    final decided = turn.role == 'accept' ? RegExp(r'^合并已经确认：把分支 \S+ 的提交 ([0-9a-f]{7})[0-9a-f]* 合并进 (\S+) 分支').firstMatch(turn.prompt) : null;
    final (head, rest) = decided != null ? ('合并已确认', '让它把提交 ${decided[1]} 合进 ${decided[2]}，只合这一个目标') : switch (turn.role) {
      'review' => ('复审', '另一个会话只读复看改动并跑测试'),
      'accept' => ('你收下了', '已经让它把改动合并回去；拿不准合并到哪个分支，它会先问你'),
      'review-feedback' => ('复审意见', '交回给它'),
      _ => ('接着做', '系统让它接着做'),
    };
    return Padding(
      padding: const EdgeInsets.only(top: 4, bottom: 14),
      child: Row(children: [
        Expanded(child: Divider(color: palette.line)),
        Flexible(flex: 4, child: Padding(padding: const EdgeInsets.symmetric(horizontal: 10), child: Text.rich(
          TextSpan(children: [
            TextSpan(text: '$head  ', style: TextStyle(color: palette.text2, fontWeight: FontWeight.w600)),
            TextSpan(text: rest),
          ]),
          textAlign: TextAlign.center, style: TextStyle(color: palette.text3, fontSize: 12.5, height: 1.5),
        ))),
        Expanded(child: Divider(color: palette.line)),
      ]),
    );
  }
}

/// A tool call's input and output, fetched when opened.
class ToolSheet extends StatefulWidget {
  const ToolSheet({super.key, required this.tool, required this.turn, required this.client});
  final Tool tool;
  final Turn turn;
  final BackendClient client;
  @override
  State<ToolSheet> createState() => _ToolSheetState();
}

class _ToolSheetState extends State<ToolSheet> {
  late Future<ToolDetail> _detail = widget.client.toolDetail(widget.turn.id, widget.tool.id);

  @override
  void didUpdateWidget(ToolSheet oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.turn.id != widget.turn.id || oldWidget.tool.id != widget.tool.id || oldWidget.client != widget.client) {
      _detail = widget.client.toolDetail(widget.turn.id, widget.tool.id);
    }
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final tool = widget.tool;
    return DraggableScrollableSheet(
      expand: false, initialChildSize: 0.6, maxChildSize: 0.92,
      builder: (context, scroll) => FutureBuilder<ToolDetail>(
        future: _detail,
        builder: (context, snapshot) {
          final detail = snapshot.data;
          final empty = switch (tool.status) {
            ToolStatus.running => '还在运行，结束后显示输出。',
            ToolStatus.waiting => '等你确认后才会运行。',
            ToolStatus.denied => '已拒绝，没有运行。',
            _ => tool.outputUnreported ? '这一步的结果 CLI 没有传出来，只有它自己看得到。' : '没有输出。',
          };
          return ListView(controller: scroll, padding: const EdgeInsets.fromLTRB(20, 0, 20, 32), children: [
            Row(children: [
              ToolGlyph(status: tool.status),
              const SizedBox(width: 8),
              Expanded(child: Text(
                tool.target.isNotEmpty && (tool.kind == ToolKind.read || tool.kind == ToolKind.edit)
                    ? '${_toolVerbs[tool.kind]} · ${_splitPath(tool.target).name}'
                    : tool.title,
                maxLines: 3, overflow: TextOverflow.ellipsis, style: Theme.of(context).textTheme.titleMedium,
              )),
              if (tool.hasDiffStat) Padding(padding: const EdgeInsets.only(left: 8), child: _DiffStat(added: tool.added ?? 0, removed: tool.removed ?? 0)),
            ]),
            const SizedBox(height: 16),
            if (snapshot.hasError) Text('读取失败：${snapshot.error}', style: TextStyle(color: palette.red)),
            if (detail == null && !snapshot.hasError) const Center(child: CircularProgressIndicator.adaptive()),
            if (detail != null) ...[
              if (detail.input.isNotEmpty) ...[_label(palette, '输入'), InputView(input: detail.input), const SizedBox(height: 18)],
              _label(palette, tool.status == ToolStatus.failed ? '错误' : '输出'),
              // Images the tool returned (e.g. Read of a picture); tapping opens one full size.
              for (final data in detail.images)
                if (_tryDecode(data) case final bytes?)
                  Padding(padding: const EdgeInsets.only(bottom: 8), child: _ToolImage(bytes: bytes)),
              if (detail.output.isEmpty && detail.images.isEmpty) Text(empty, style: TextStyle(color: palette.text3)),
              if (detail.output.isNotEmpty) _Box(child: SelectableText(detail.output, style: mono.copyWith(color: tool.status == ToolStatus.failed ? palette.red : palette.text2))),
            ],
          ]);
        },
      ),
    );
  }

  Uint8List? _tryDecode(String data) {
    try {
      return base64Decode(data);
    } catch (_) {
      return null;
    }
  }

  Widget _label(Palette palette, String text) =>
      Padding(padding: const EdgeInsets.only(bottom: 6), child: Text(text, style: TextStyle(color: palette.text3, fontSize: 12, fontWeight: FontWeight.w600, letterSpacing: 0.5)));
}

class _ToolImage extends StatelessWidget {
  const _ToolImage({required this.bytes});
  final Uint8List bytes;
  @override
  Widget build(BuildContext context) => GestureDetector(
        onTap: () => openImage(context, bytes),
        child: Align(alignment: Alignment.centerLeft, child: ClipRRect(borderRadius: BorderRadius.circular(10),
            child: ConstrainedBox(constraints: const BoxConstraints(maxHeight: 260), child: Image.memory(bytes, fit: BoxFit.contain)))),
      );
}

class _Box extends StatelessWidget {
  const _Box({required this.child, this.dark = false});
  final Widget child;
  final bool dark;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return Container(
      width: double.infinity, padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(color: dark ? palette.code : palette.fill, borderRadius: BorderRadius.circular(10)),
      child: child,
    );
  }
}

/// A tool input the way a person checks it: the command, the edit as a diff, the file written, or JSON.
class InputView extends StatelessWidget {
  const InputView({super.key, required this.input});
  final Map<String, dynamic> input;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final raw = input['rawInput'] is Map ? (input['rawInput'] as Map).cast<String, dynamic>() : input;
    final file = [raw['file_path'], raw['filePath'], raw['path'], raw['Path'], raw['notebook_path'], raw['TargetFile'], raw['AbsolutePath']].whereType<String>().firstOrNull;
    final rawCommand = raw['command'] ?? raw['cmd'] ?? raw['CommandLine'];
    final command = rawCommand is List ? rawCommand.join(' ') : rawCommand;
    final children = <Widget>[];
    if (file != null) {
      children.add(Padding(padding: const EdgeInsets.only(bottom: 6), child: Row(children: [
        Icon(Icons.description_outlined, size: 14, color: palette.text3), const SizedBox(width: 6),
        Expanded(child: Text(file.replaceFirst(RegExp(r'^/workspace/'), ''), style: mono.copyWith(color: palette.text2))),
      ])));
    }
    if (command is String && command.isNotEmpty) {
      children.add(_Box(dark: true, child: SelectableText('\$ $command', style: mono.copyWith(color: const Color(0xFFE3E7EF)))));
    } else if (raw['old_string'] is String || raw['new_string'] is String) {
      children.add(Diff(removed: raw['old_string'] as String? ?? '', added: raw['new_string'] as String? ?? ''));
    } else if (raw['Target'] is String || raw['Replacement'] is String) {
      children.add(Diff(removed: raw['Target'] as String? ?? '', added: raw['Replacement'] as String? ?? ''));
    } else if ((raw['content'] is String || raw['Content'] is String) && file != null) {
      children.add(Diff(removed: '', added: (raw['content'] ?? raw['Content']) as String));
    } else {
      final rest = Map.of(raw)..removeWhere((key, _) => file != null && ['file_path', 'filePath', 'path', 'Path', 'notebook_path', 'TargetFile', 'AbsolutePath'].contains(key));
      if (rest.isNotEmpty) children.add(_Box(child: SelectableText(const JsonEncoder.withIndent('  ').convert(rest), style: mono.copyWith(color: palette.text2))));
    }
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: children);
  }
}

class Diff extends StatelessWidget {
  const Diff({super.key, required this.removed, required this.added, this.maxLines});
  final String removed, added;
  final int? maxLines;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    List<Widget> lines(String text, String sign, Color color) {
      if (text.isEmpty) return const [];
      var all = text.split('\n');
      if (maxLines != null && all.length > maxLines!) {
        all = [...all.take(maxLines!), '…'];
      }
      return [for (final line in all) Container(
        width: double.infinity, color: color.withValues(alpha: 0.1), padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 2),
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          SizedBox(width: 14, child: Text(sign, style: mono.copyWith(color: color, fontWeight: FontWeight.w600))),
          Expanded(child: Text(line, style: mono.copyWith(color: color))),
        ]),
      )];
    }
    return ClipRRect(borderRadius: BorderRadius.circular(10), child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      ...lines(removed, '−', palette.red), ...lines(added, '+', palette.green),
    ]));
  }
}

class ApprovalCard extends StatefulWidget {
  const ApprovalCard({super.key, required this.turn, required this.permission, required this.client, required this.onDone});
  final Turn turn;
  final Permission permission;
  final BackendClient client;
  final VoidCallback onDone;
  @override
  State<ApprovalCard> createState() => _ApprovalCardState();
}

class _ApprovalCardState extends State<ApprovalCard> {
  bool busy = false;
  Future<void> _decide(bool allow) async {
    setState(() => busy = true);
    try {
      await widget.client.decide(widget.turn.id, widget.permission.id, allow: allow);
      widget.onDone();
    } on BackendError catch (error) {
      if (mounted) showMessage(context, error.message);
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    Map<String, dynamic> input = {};
    try { input = (jsonDecode(widget.permission.details) as Map).cast<String, dynamic>(); } catch (_) {}
    return ActionCard(
      icon: Icons.shield_outlined, title: widget.permission.title, subtitle: '需要你确认这一步操作',
      body: input.isEmpty ? null : InputView(input: input),
      actions: [
        OutlinedButton(onPressed: busy ? null : () => _decide(false), child: const Text('拒绝')),
        FilledButton.icon(onPressed: busy || !widget.permission.allow ? null : () => _decide(true), icon: const Icon(Icons.check, size: 18), label: const Text('允许')),
      ],
      palette: palette,
    );
  }
}

class QuestionCard extends StatefulWidget {
  const QuestionCard({super.key, required this.turn, required this.permission, required this.client, required this.onDone});
  final Turn turn;
  final Permission permission;
  final BackendClient client;
  final VoidCallback onDone;
  @override
  State<QuestionCard> createState() => _QuestionCardState();
}

class _QuestionCardState extends State<QuestionCard> {
  final Map<String, Set<String>> picked = {};
  final Map<String, TextEditingController> other = {};
  bool busy = false;

  @override
  void dispose() {
    for (final c in other.values) {
      c.dispose();
    }
    super.dispose();
  }

  Map<String, String> get answers {
    final result = <String, String>{};
    for (final question in widget.permission.questions!) {
      final values = [...?picked[question.question], if ((other[question.question]?.text.trim() ?? '').isNotEmpty) other[question.question]!.text.trim()];
      if (values.isNotEmpty) result[question.question] = values.join(', ');
    }
    return result;
  }

  Future<void> _submit() async {
    setState(() => busy = true);
    try {
      await widget.client.answer(widget.turn.id, widget.permission.id, answers);
      widget.onDone();
    } on BackendError catch (error) {
      if (mounted) showMessage(context, error.message);
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final questions = widget.permission.questions!;
    return ActionCard(
      icon: Icons.help_outline, title: '需要你回答', subtitle: '回答后会继续执行', palette: palette,
      body: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        for (final question in questions) ...[
          Padding(padding: const EdgeInsets.only(bottom: 8), child: Text(question.question, style: TextStyle(color: palette.text, fontWeight: FontWeight.w500))),
          Wrap(spacing: 8, runSpacing: 8, children: [
            for (final option in question.options)
              ChoiceChip(
                label: option.description.isEmpty
                    ? Text(option.label)
                    : Column(
                        mainAxisSize: MainAxisSize.min,
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(option.label, style: const TextStyle(fontWeight: FontWeight.w500)),
                          Text(option.description, style: TextStyle(fontSize: 11.5, color: palette.text3)),
                        ],
                      ),
                tooltip: option.description.isEmpty ? null : option.description,
                selected: picked[question.question]?.contains(option.label) ?? false,
                onSelected: (selected) => setState(() {
                  final set = picked.putIfAbsent(question.question, () => {});
                  if (!question.multiSelect) set.clear();
                  if (selected) { set.add(option.label); } else { set.remove(option.label); }
                }),
              ),
          ]),
          Padding(padding: const EdgeInsets.only(top: 8, bottom: 14), child: TextField(
            controller: other.putIfAbsent(question.question, TextEditingController.new),
            // A question without choices is answered in this box, so it is not optional there.
            decoration: InputDecoration(hintText: question.options.isEmpty ? '请填写回答' : '其他回答（可选）'), onChanged: (_) => setState(() {}),
          )),
        ],
      ]),
      actions: [FilledButton(onPressed: busy || answers.length != questions.length ? null : _submit, child: const Text('提交回答'))],
    );
  }
}

/// A card that waits for the user: an icon, a title and what it is about, then the buttons that answer it.
class ActionCard extends StatelessWidget {
  const ActionCard({super.key, required this.icon, required this.title, required this.subtitle, required this.actions, required this.palette, this.body});
  final IconData icon;
  final String title, subtitle;
  final Widget? body;
  final List<Widget> actions;
  final Palette palette;
  @override
  Widget build(BuildContext context) => Container(
        margin: const EdgeInsets.only(top: 6, bottom: 8),
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(color: palette.surface, borderRadius: BorderRadius.circular(16),
            border: Border.all(color: palette.line, width: 0.75),
            boxShadow: [BoxShadow(color: Colors.black.withValues(alpha: 0.06), blurRadius: 18, offset: const Offset(0, 4))]),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Row(children: [
            Container(width: 32, height: 32, decoration: BoxDecoration(color: palette.accent.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(9)),
                child: Icon(icon, size: 18, color: palette.accent)),
            const SizedBox(width: 10),
            Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(title, style: TextStyle(fontWeight: FontWeight.w600, color: palette.text)),
              Text(subtitle, style: TextStyle(color: palette.text3, fontSize: 12.5)),
            ])),
          ]),
          if (body != null) Padding(padding: const EdgeInsets.only(top: 12), child: body),
          if (actions.isNotEmpty) ...[
            const SizedBox(height: 12),
            Wrap(alignment: WrapAlignment.end, spacing: 8, runSpacing: 8, children: actions),
          ],
        ]),
      );
}

class RunningStatus extends StatelessWidget {
  const RunningStatus({super.key, this.stopping = false, this.starting = false});
  final bool stopping;
  final bool starting;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final color = stopping ? palette.accent : palette.text3;
    final label = stopping ? '正在停止…' : starting ? '正在启动…' : '思考中…';
    return Padding(padding: const EdgeInsets.only(top: 4), child: Row(children: [
      SizedBox(width: 11, height: 11, child: CircularProgressIndicator(strokeWidth: 1.5, color: color)),
      const SizedBox(width: 7),
      Text(label, style: TextStyle(color: color, fontSize: 12.5, fontWeight: FontWeight.w500)),
    ]));
  }
}

class _Note extends StatelessWidget {
  const _Note({required this.icon, required this.text, required this.color});
  final IconData icon;
  final String text;
  final Color color;
  @override
  Widget build(BuildContext context) => Padding(padding: const EdgeInsets.only(top: 6), child: Row(children: [
        Icon(icon, size: 14, color: color), const SizedBox(width: 6), Text(text, style: TextStyle(color: color, fontSize: 13)),
      ]));
}
