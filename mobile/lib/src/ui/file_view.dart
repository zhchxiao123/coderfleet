// What a message's files and words offer beyond showing them, alike in a conversation and in 领航: an image full screen (zoom,
// 还原, save, share), a file previewed as the App's file panel shows it (HTML as its source) and saved, and 复制整条 on the
// long-press menu of a message's text.

// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/services.dart';
import 'package:share_plus/share_plus.dart';

import '../backend.dart';
import '../models.dart';
import 'theme.dart';
import 'video_view.dart';

/// Saves a file where the user chooses; false when they cancelled. Tests replace it.
Future<bool> Function(String name, Uint8List bytes) saveSentFile =
    (name, bytes) async => await FilePicker.saveFile(fileName: name, bytes: bytes) != null;

Rect? _shareOrigin;

/// Hands a file to the system's share sheet (where an image can also be copied, as 拷贝 on iOS). Tests replace it.
Future<void> Function(String name, Uint8List bytes, String mime) shareFile = (name, bytes, mime) async {
  await SharePlus.instance.share(ShareParams(
    files: [XFile.fromData(bytes, mimeType: mime, name: name)],
    fileNameOverrides: [name],
    sharePositionOrigin: _shareOrigin,
  ));
};

/// Saves [bytes] as [name] and says how it went.
Future<void> saveBytes(BuildContext context, String name, Uint8List bytes) async {
  try {
    final saved = await saveSentFile(name, bytes);
    if (context.mounted && saved) showMessage(context, '已保存 $name');
  } catch (_) {
    if (context.mounted) showMessage(context, '保存失败');
  }
}

String _imageMime(String name) => switch (name.split('.').last.toLowerCase()) {
      'jpg' || 'jpeg' => 'image/jpeg', 'gif' => 'image/gif', 'webp' => 'image/webp', _ => 'image/png' };

// ── 复制整条 ──

/// The whole message the text inside belongs to, offered as 复制整条 on its long-press menu (see [copyMenu]).
class WholeMessage extends InheritedWidget {
  const WholeMessage({super.key, required this.text, required super.child});
  final String text;
  static String? of(BuildContext context) => context.dependOnInheritedWidgetOfExactType<WholeMessage>()?.text;
  @override
  bool updateShouldNotify(WholeMessage oldWidget) => oldWidget.text != text;
}

/// The system's menu for selected text (复制, 全选…) with 复制整条 first when the text is part of a [whole] message (first: a narrow
/// toolbar puts its last items behind ⋮).
Widget copyMenu(BuildContext context, EditableTextState state, String? whole) {
  final items = [
    if (whole != null && whole.isNotEmpty)
      ContextMenuButtonItem(label: '复制整条', onPressed: () {
        Clipboard.setData(ClipboardData(text: whole));
        state.hideToolbar();
        showMessage(context, '已复制整条消息');
      }),
    ...state.contextMenuButtonItems,
  ];
  return AdaptiveTextSelectionToolbar.buttonItems(anchors: state.contextMenuAnchors, buttonItems: items);
}

/// A small button that copies a whole message.
class CopyButton extends StatelessWidget {
  const CopyButton({super.key, required this.text, this.tooltip = '复制这条消息', this.inLine = false});
  final String text, tooltip;
  /// On a line of text (a message's time): no taller than the line.
  final bool inLine;
  @override
  Widget build(BuildContext context) => IconButton(
        icon: Icon(Icons.copy_rounded, size: inLine ? 14 : 15, color: context.palette.text3), tooltip: tooltip, visualDensity: VisualDensity.compact,
        constraints: BoxConstraints(minWidth: 36, minHeight: inLine ? 28 : 36), padding: EdgeInsets.zero,
        style: inLine ? const ButtonStyle(tapTargetSize: MaterialTapTargetSize.shrinkWrap) : null,
        onPressed: () async {
          await Clipboard.setData(ClipboardData(text: text));
          if (context.mounted) showMessage(context, '已复制');
        });
}

// ── Images ──

/// Opens an image full screen.
Future<void> openImage(BuildContext context, Uint8List bytes, {String name = 'image.png'}) =>
    Navigator.of(context).push(MaterialPageRoute(fullscreenDialog: true, builder: (_) => ImageViewer(bytes: bytes, name: name)));

/// An image full screen: pinch or double-tap to zoom, 还原 back to fitting the screen, 保存, and 分享 (copy it from the share sheet).
class ImageViewer extends StatefulWidget {
  const ImageViewer({super.key, required this.bytes, this.name = 'image.png'});
  final Uint8List bytes;
  final String name;
  @override
  State<ImageViewer> createState() => _ImageViewerState();
}

class _ImageViewerState extends State<ImageViewer> {
  final controller = TransformationController();
  Offset tapped = Offset.zero;
  bool zoomed = false;

  @override
  void initState() {
    super.initState();
    controller.addListener(() {
      final now = controller.value.getMaxScaleOnAxis() > 1.01;
      if (now != zoomed) setState(() => zoomed = now);
    });
  }

  @override
  void dispose() {
    controller.dispose();
    super.dispose();
  }

  void reset() => controller.value = Matrix4.identity();

  /// A double tap zooms in on the point tapped, or back out when zoomed.
  void toggle() {
    if (zoomed) return reset();
    const scale = 2.5;
    controller.value = Matrix4.diagonal3Values(scale, scale, 1)..setTranslationRaw(-tapped.dx * (scale - 1), -tapped.dy * (scale - 1), 0);
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        backgroundColor: Colors.black,
        appBar: AppBar(
          backgroundColor: Colors.black,
          foregroundColor: Colors.white,
          systemOverlayStyle: SystemUiOverlayStyle.light,
          actions: [
            IconButton(icon: const Icon(Icons.fit_screen_outlined), tooltip: '还原', onPressed: zoomed ? reset : null),
            Builder(builder: (btnCtx) => IconButton(
              icon: const Icon(Icons.ios_share),
              tooltip: '分享',
              onPressed: () {
                final box = btnCtx.findRenderObject() as RenderBox?;
                _shareOrigin = box != null && box.hasSize ? box.localToGlobal(Offset.zero) & box.size : null;
                shareFile(widget.name, widget.bytes, _imageMime(widget.name));
              },
            )),
            IconButton(icon: const Icon(Icons.download_rounded), tooltip: '保存', onPressed: () => saveBytes(context, widget.name, widget.bytes)),
          ],
        ),
        body: GestureDetector(
          onDoubleTapDown: (details) => tapped = details.localPosition,
          onDoubleTap: toggle,
          child: InteractiveViewer(transformationController: controller, minScale: 1, maxScale: 8,
              child: SizedBox.expand(child: Center(child: Image.memory(widget.bytes)))),
        ),
      );
}

// ── Files ──

/// Opens a file as the App's file panel shows it: [load] reads the preview, [read] the whole file to save.
Future<void> openFile(BuildContext context, {required String name, required Future<FilePreview> Function() load,
    required Future<({String name, Uint8List bytes})> Function() read}) =>
    Navigator.of(context).push(MaterialPageRoute(builder: (_) => FileView(name: name, load: load, read: read)));

/// A file: an image (tap for full screen), text, or HTML as its source (nothing of it runs here; the desktop App can draw it);
/// a binary file only named. 下载 saves it whole. A failure says so and still offers 下载.
class FileView extends StatefulWidget {
  const FileView({super.key, required this.name, required this.load, required this.read});
  final String name;
  final Future<FilePreview> Function() load;
  final Future<({String name, Uint8List bytes})> Function() read;
  @override
  State<FileView> createState() => _FileViewState();
}

class _FileViewState extends State<FileView> {
  late final Future<FilePreview> preview = widget.load();
  bool saving = false;

  Future<void> _save() async {
    setState(() => saving = true);
    try {
      final file = await widget.read();
      if (mounted) await saveBytes(context, file.name, file.bytes);
    } on BackendError catch (error) {
      if (mounted) showMessage(context, error.message);
    } catch (_) {
      if (mounted) showMessage(context, '下载失败');
    } finally {
      if (mounted) setState(() => saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final note = TextStyle(color: palette.text3, fontSize: 13);
    return Scaffold(
      appBar: AppBar(title: Text(widget.name, maxLines: 1, overflow: TextOverflow.ellipsis), actions: [
        IconButton(tooltip: '下载', onPressed: saving ? null : _save,
            icon: saving ? SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: palette.text3)) : const Icon(Icons.download_rounded)),
      ]),
      body: FutureBuilder<FilePreview>(
        future: preview,
        builder: (context, snapshot) {
          if (snapshot.hasError) {
            final error = snapshot.error;
            return Center(child: Padding(padding: const EdgeInsets.all(24), child: Text(
                '读取失败：${error is BackendError ? error.message : error}。可以试试右上角的下载。', textAlign: TextAlign.center, style: note)));
          }
          final file = snapshot.data;
          if (file == null) return const Center(child: CircularProgressIndicator.adaptive());
          if (file.kind == 'image' && file.bytes != null) {
            return GestureDetector(onTap: () => openImage(context, file.bytes!, name: widget.name),
                child: Center(child: Padding(padding: const EdgeInsets.all(16), child: Image.memory(file.bytes!))));
          }
          if (file.video != null) return VideoView(source: file.video!);
          if (file.kind != 'text') {
            return Center(child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 520),
              child: Padding(padding: const EdgeInsets.all(24),
                child: Text('这个文件不能在手机上预览，可以下载后用别的 App 打开。', textAlign: TextAlign.center, style: note)),
            ));
          }
          final html = RegExp(r'\.html?$', caseSensitive: false).hasMatch(widget.name);
          return Center(child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 820),
            child: ListView(padding: const EdgeInsets.all(16), children: [
              if (html) Padding(padding: const EdgeInsets.only(bottom: 10),
                  child: Text('这是网页的源码，这里不运行它。要看效果，在电脑上的 App 里预览，或下载后用浏览器打开。', style: note)),
              Container(
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(color: palette.fill, borderRadius: BorderRadius.circular(10)),
                child: SelectableText(file.content, style: mono.copyWith(color: palette.text, fontSize: 12.5)),
              ),
              if (file.truncated) Padding(padding: const EdgeInsets.only(top: 10), child: Text('只显示了前 512 KB。', style: note)),
            ]),
          ));
        },
      ),
    );
  }
}

/// Opens a file given with a message (a project's upload, or 领航's when [projectId] is null).
Future<void> openUpload(BuildContext context, BackendClient client, String? projectId, String path) => openFile(context, name: uploadName(path),
    load: () => client.uploadPreview(projectId, path), read: () => client.uploadFile(projectId, path));
