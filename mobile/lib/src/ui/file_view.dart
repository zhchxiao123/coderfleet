// What a message's files and words offer beyond showing them, alike in a conversation and in 领航: an image full screen (zoom,
// 还原, save, share), a file previewed as the App's file panel shows it (Markdown rendered, HTML rendered in a sandbox with
// 预览/源码 switch) and saved, Markdown rendering shared with chat answers, and 复制整条 on the long-press menu of a message's text.

// flutter_markdown_plus builds on this library; one Material keeps one theme.
// ignore: deprecated_member_use
import 'package:flutter/cupertino.dart' show CupertinoIcons;
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/services.dart';
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';
import 'package:share_plus/share_plus.dart';
import 'package:markdown/markdown.dart' as md;
import 'package:url_launcher/url_launcher.dart';

import '../backend.dart';
import '../models.dart';
import 'glass.dart';
import 'html_view.dart';
import 'theme.dart';
import 'sidebar.dart' show hasRail, iosSubpageAppBar, phoneCanvas;
import 'window_controls.dart';
import 'video_view.dart';

export 'html_view.dart' show HtmlPreview, allowHtmlNavigation, htmlFramePolicy, htmlPreviewBuilder, sandboxHtml;

part 'phone_code.dart';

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
        appBar: WindowAppBar(context, AppBar(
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
        )),
        body: GestureDetector(
          onDoubleTapDown: (details) => tapped = details.localPosition,
          onDoubleTap: toggle,
          child: InteractiveViewer(transformationController: controller, minScale: 1, maxScale: 8,
              child: SizedBox.expand(child: Center(child: Image.memory(widget.bytes)))),
        ),
      );
}

// ── Markdown ──

/// Markdown text rendered in the App's style (following light/dark [Palette]): headings, lists, code blocks, tables, links.
/// Shared by chat answers and Markdown file previews.
class Answer extends StatelessWidget {
  const Answer({super.key, required this.text, this.onConversation, this.padding = const EdgeInsets.only(bottom: 8)});
  final String text;
  /// Opens a conversation the text names with a `conv:<id>` link (领航's words); without it such links stay inert.
  final void Function(String conversationId)? onConversation;
  final EdgeInsetsGeometry padding;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final phone = !hasRail(context);
    final base = TextStyle(fontSize: phone ? 16 : 15.5, height: 1.65, color: palette.text);
    // The menu is built in the overlay, outside this message: what it copies whole is read here.
    final whole = WholeMessage.of(context);
    return Padding(
      padding: padding,
      child: MarkdownBody(
        data: text, selectable: true,
        // A long press on the words: the system's menu, plus 复制整条 inside a whole message (WholeMessage).
        contextMenuBuilder: (menuContext, state) => copyMenu(menuContext, state, whole),
        // An image the words point to is not fetched (as on the desktop): it shows as a link to open in the browser.
        imageBuilder: (uri, title, alt) => _ImageLink(uri: uri, label: (alt ?? '').trim().isNotEmpty ? alt!.trim() : (title ?? '').trim().isNotEmpty ? title!.trim() : '图片'),
        styleSheet: MarkdownStyleSheet(
          p: base, listBullet: base, a: base.copyWith(color: palette.accent), checkbox: base.copyWith(color: palette.accent),
          h1: base.copyWith(fontSize: 21, fontWeight: FontWeight.w700), h2: base.copyWith(fontSize: 18.5, fontWeight: FontWeight.w700),
          h3: base.copyWith(fontSize: 16.5, fontWeight: FontWeight.w600), h4: base.copyWith(fontSize: 15.5, fontWeight: FontWeight.w600),
          h5: base.copyWith(fontSize: 14.5, fontWeight: FontWeight.w600), h6: base.copyWith(fontSize: 14, fontWeight: FontWeight.w600, color: palette.text2),
          code: mono.copyWith(color: palette.text, backgroundColor: palette.fill),
          codeblockDecoration: BoxDecoration(color: phone ? Colors.transparent : palette.code, borderRadius: BorderRadius.circular(12)),
          codeblockPadding: const EdgeInsets.all(12),
          blockquoteDecoration: BoxDecoration(border: Border(left: BorderSide(color: palette.line, width: 3))),
          blockquotePadding: const EdgeInsets.only(left: 12),
          blockquote: base.copyWith(color: palette.text2),
          horizontalRuleDecoration: BoxDecoration(border: Border(top: BorderSide(color: palette.line))),
          tableBorder: TableBorder.all(color: palette.line), tableHead: base.copyWith(fontWeight: FontWeight.w600),
          tableBody: base.copyWith(fontSize: 14), tableCellsPadding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
        ),
        // Links open in the phone's browser; anything that is not a web address stays inert.
        onTapLink: (_, href, _) {
          final conversation = RegExp(r'^conv:([\w-]+)$').firstMatch(href ?? '')?.group(1);
          if (conversation != null) return onConversation?.call(conversation);
          final uri = Uri.tryParse(href ?? '');
          if (uri != null && (uri.isScheme('http') || uri.isScheme('https'))) launchUrl(uri, mode: LaunchMode.externalApplication).ignore();
        },
        builders: {'pre': _CodeBlock(palette, phone)},
      ),
    );
  }
}

/// An image of an answer's Markdown, not fetched: its words as a link that opens a web address in the browser.
class _ImageLink extends StatelessWidget {
  const _ImageLink({required this.uri, required this.label});
  final Uri uri;
  final String label;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final web = uri.isScheme('http') || uri.isScheme('https');
    return GestureDetector(
      onTap: web ? () => launchUrl(uri, mode: LaunchMode.externalApplication).ignore() : null,
      child: Text.rich(TextSpan(children: [
        WidgetSpan(alignment: PlaceholderAlignment.middle, child: Icon(Icons.image_outlined, size: 15, color: web ? palette.accent : palette.text3)),
        TextSpan(text: ' $label', style: TextStyle(color: web ? palette.accent : palette.text3)),
      ])),
    );
  }
}

/// A fenced block carries its language on the nested code element.
class _CodeBlock extends MarkdownElementBuilder {
  _CodeBlock(this.palette, this.phone);
  final bool phone;
  String language = '';

  @override
  void visitElementBefore(md.Element element) {
    final code = element.children?.firstOrNull;
    language = code is md.Element ? (code.attributes['class'] ?? '').replaceFirst('language-', '') : '';
  }
  final Palette palette;
  @override
  bool isBlockElement() => true;

  @override
  Widget? visitText(md.Text text, TextStyle? preferredStyle) => phone
      ? _PhoneCode(language: language, source: text.text.replaceFirst(RegExp(r'\n$'), ''))
      : Container(
        width: double.infinity,
        margin: const EdgeInsets.symmetric(vertical: 4),
        padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(color: palette.code, borderRadius: BorderRadius.circular(12)),
        child: SingleChildScrollView(
          scrollDirection: Axis.horizontal,
          child: Text(text.text.replaceAll(RegExp(r'\n$'), ''), style: mono.copyWith(color: const Color(0xFFE3E7EF), backgroundColor: Colors.transparent)),
        ),
      );
}

// ── Files ──

/// Opens a file as the App's file panel shows it: [load] reads the preview, [read] the whole file to save.
Future<void> openFile(BuildContext context, {required String name, required Future<FilePreview> Function() load,
    required Future<({String name, Uint8List bytes})> Function() read}) =>
    Navigator.of(context).push(MaterialPageRoute(builder: (_) => FileView(name: name, load: load, read: read)));

/// A file: an image (tap for full screen), read-only PDF pages, text, Markdown rendered, or HTML rendered in a sandbox with a 预览/源码 switch
/// (nothing of its scripts or network loads run); a binary file only named. 复制 copies text as-is; 下载 saves it whole.
/// A failure says so and still offers 下载.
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
  bool htmlPreview = true;
  bool get _namedPdf => widget.name.toLowerCase().endsWith('.pdf');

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

  Future<void> _copy(String content) async {
    await Clipboard.setData(ClipboardData(text: content));
    if (mounted) showMessage(context, '已复制');
  }

  Widget _sourceBox(String content, Palette palette) => Container(
        padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(color: palette.fill, borderRadius: BorderRadius.circular(10)),
        child: SelectableText(content, style: mono.copyWith(color: palette.text, fontSize: 12.5)),
      );

  Widget _htmlBody(FilePreview file, Palette palette, TextStyle note) {
    if (file.truncated) {
      return Center(child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 820),
        child: ListView(padding: const EdgeInsets.all(16), children: [
          _sourceBox(file.content, palette),
          Padding(padding: const EdgeInsets.only(top: 10),
              child: Text('文件较大，只显示前 512 KB 的源码。可下载查看完整文件。', style: note)),
        ]),
      ));
    }
    return SafeArea(
      top: false,
      child: Center(child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 1000),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 10),
            child: Align(
              alignment: Alignment.centerLeft,
              child: SegmentedButton<bool>(
                showSelectedIcon: false,
                segments: const [
                  ButtonSegment(value: true, label: Text('预览')),
                  ButtonSegment(value: false, label: Text('源码')),
                ],
                selected: {htmlPreview},
                onSelectionChanged: (next) => setState(() => htmlPreview = next.first),
              ),
            ),
          ),
          Expanded(
            child: htmlPreview
                ? Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 16),
                    child: HtmlPreview(content: file.content),
                  )
                : ListView(
                    padding: const EdgeInsets.symmetric(horizontal: 16),
                    children: [_sourceBox(file.content, palette)],
                  ),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 10, 16, 12),
            child: Text('支持页面内交互，不加载外部资源。', style: note),
          ),
        ]),
      )),
    );
  }

  Widget _body(BuildContext context, AsyncSnapshot<FilePreview> snapshot, Palette palette, TextStyle note) {
    if (snapshot.hasError) {
      final error = snapshot.error;
      final hint = error is BackendError && error.status == 413 ? '' : '。可以试试右上角的下载。';
      return Center(child: Padding(padding: const EdgeInsets.all(24), child: Text(
          '读取失败：${error is BackendError ? error.message : error}$hint', textAlign: TextAlign.center, style: note)));
    }
    final file = snapshot.data;
    if (file == null) return const Center(child: CircularProgressIndicator.adaptive());
    if (file.kind == 'pdf') return _PdfView(first: file);
    if (_namedPdf && (file.kind == 'text' || file.kind == 'binary')) {
      return Center(child: Padding(padding: const EdgeInsets.all(24),
        child: Text('当前后端不支持 PDF 预览，请更新后端或下载后查看。', textAlign: TextAlign.center, style: note)));
    }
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
    final fileName = widget.name.isNotEmpty ? widget.name : file.name;
    final html = RegExp(r'\.html?$', caseSensitive: false).hasMatch(fileName);
    if (html) return _htmlBody(file, palette, note);
    final markdown = RegExp(r'\.(md|markdown)$', caseSensitive: false).hasMatch(fileName);
    return Center(child: ConstrainedBox(
      constraints: const BoxConstraints(maxWidth: 820),
      child: ListView(padding: const EdgeInsets.all(16), children: [
        if (markdown)
          Container(
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(color: palette.surface, borderRadius: BorderRadius.circular(12)),
            child: Answer(text: file.content, padding: EdgeInsets.zero),
          )
        else
          _sourceBox(file.content, palette),
        if (file.truncated) Padding(padding: const EdgeInsets.only(top: 10), child: Text('只显示了前 512 KB。', style: note)),
      ]),
    ));
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final note = TextStyle(color: palette.text3, fontSize: 13);
    return FutureBuilder<FilePreview>(
      future: preview,
      builder: (context, snapshot) {
        final file = snapshot.data;
        final textFile = file != null && file.kind == 'text' && !_namedPdf;
        final ios = iosGlass(context);
        return Scaffold(
          backgroundColor: ios && !hasRail(context) ? phoneCanvas(context) : null,
          appBar: WindowAppBar(
            context,
            iosSubpageAppBar(
              context,
              rail: hasRail(context),
              // FileView is pushed full screen even when the underlying workspace has a rail.
              leading: hasRail(context) && Navigator.canPop(context) ? const BackButton() : null,
              title: Text(widget.name, maxLines: 1, overflow: TextOverflow.ellipsis),
              actions: [
                if (textFile)
                  IconButton(
                    tooltip: '复制',
                    onPressed: () => _copy(file.content),
                    icon: Icon(ios ? CupertinoIcons.doc_on_doc : Icons.copy_rounded),
                  ),
                IconButton(
                  tooltip: '下载',
                  onPressed: saving ? null : _save,
                  icon: saving
                      ? SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: palette.text3))
                      : Icon(ios ? CupertinoIcons.arrow_down_to_line : Icons.download_rounded),
                ),
              ],
            ),
          ),
          body: _body(context, snapshot, palette, note),
        );
      },
    );
  }
}

/// Opens a file given with a message (a project's upload, or 领航's when [projectId] is null).
Future<void> openUpload(BuildContext context, BackendClient client, String? projectId, String path) => openFile(context, name: uploadName(path),
    load: () => client.uploadPreview(projectId, path), read: () => client.uploadFile(projectId, path));

/// The backend sends just the selected page. Keep navigation usable if one page fails.
class _PdfView extends StatefulWidget {
  const _PdfView({required this.first});
  final FilePreview first;

  @override
  State<_PdfView> createState() => _PdfViewState();
}

class _PdfViewState extends State<_PdfView> {
  late FilePreview file = widget.first;
  final transform = TransformationController();
  bool loading = false;
  String failure = '';

  @override
  void dispose() {
    transform.dispose();
    super.dispose();
  }

  Future<void> _go(int page) async {
    setState(() => loading = true);
    try {
      final next = await widget.first.loadPage!(page);
      if (!mounted) return;
      if (next.kind != 'pdf' || next.page != page || next.bytes == null) {
        failure = next.error.isEmpty ? '文件已变化，请重新打开。' : next.error;
      } else {
        file = next;
        failure = '';
        transform.value = Matrix4.identity();
      }
    } on BackendError catch (error) {
      failure = error.message;
    } catch (_) {
      failure = 'PDF 页面读取失败，请重试。';
    } finally {
      if (mounted) setState(() => loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final enabled = !loading && widget.first.loadPage != null;
    final palette = context.palette;
    Widget note(String text) => Padding(padding: const EdgeInsets.all(20),
      child: Text(text, textAlign: TextAlign.center, style: TextStyle(color: palette.text2)));
    if (file.bytes == null) return Center(child: note(file.error.isEmpty ? 'PDF 无法预览，请下载后查看。' : file.error));
    return SafeArea(top: false, child: Column(children: [
      Expanded(child: Container(
        color: palette.fill,
        width: double.infinity,
        padding: const EdgeInsets.all(12),
        child: loading ? const Center(child: CircularProgressIndicator.adaptive()) : InteractiveViewer(
          transformationController: transform,
          maxScale: 5,
          child: Image.memory(file.bytes!, fit: BoxFit.contain, semanticLabel: 'PDF 第 ${file.page} 页',
            errorBuilder: (_, _, _) => Center(child: note('PDF 页面无法显示，请下载后查看。'))),
        ),
      )),
      if (failure.isNotEmpty) note(failure),
      Row(mainAxisAlignment: MainAxisAlignment.center, children: [
        IconButton(tooltip: '上一页', icon: const Icon(Icons.chevron_left),
          onPressed: enabled && file.page > 1 ? () => _go(file.page - 1) : null),
        Text('${file.page} / ${file.pages}'),
        IconButton(tooltip: '下一页', icon: const Icon(Icons.chevron_right),
          onPressed: enabled && file.page < file.pages ? () => _go(file.page + 1) : null),
        const SizedBox(width: 16),
        IconButton(tooltip: '还原', icon: const Icon(Icons.fit_screen_outlined),
          onPressed: () => transform.value = Matrix4.identity()),
      ]),
    ]));
  }
}
