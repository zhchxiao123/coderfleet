// Sandboxed HTML preview for mobile FileView: mirrors the desktop's htmlFrame
// (node-app/ui/js/files.js) — JavaScript disabled, CSP blocks all network/external
// loads (only inline styles and data: images/fonts), and navigation is blocked.

// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:webview_flutter/webview_flutter.dart';

import 'theme.dart';

/// Same Content-Security-Policy as the desktop's `FRAME_POLICY` (files.js):
/// blocks scripts, network fetches, frames, and external resources; permits inline styles and `data:` images/fonts.
const htmlFramePolicy = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:";

/// Wraps raw HTML with strict CSP and `no-referrer` meta tags while keeping any leading `<!doctype ...>`
/// first so browsers stay in standards mode and cannot be tricked by comments before `<head>`.
String sandboxHtml(String content) {
  const headMeta = '<meta http-equiv="Content-Security-Policy" content="$htmlFramePolicy">'
      '<meta name="referrer" content="no-referrer">';
  final doctype = RegExp(r'^\s*<!doctype\b[^>]*>', caseSensitive: false).firstMatch(content);
  if (doctype != null) {
    return '${content.substring(0, doctype.end)}$headMeta${content.substring(doctype.end)}';
  }
  return '$headMeta$content';
}

/// Only the initial in-memory document (`about:blank`) and same-document anchor jumps (`about:blank#...`)
/// are allowed; every external URL, file URL, or custom scheme is blocked.
bool allowHtmlNavigation(String url) => url == 'about:blank' || url.startsWith('about:blank#');

/// Builds the sandboxed HTML preview widget for [html] (already wrapped by [sandboxHtml]).
/// Uses [WebViewWidget] when a platform WebView is registered; tests can replace it.
Widget Function(BuildContext context, String html) htmlPreviewBuilder = _defaultHtmlPreview;

Widget _defaultHtmlPreview(BuildContext context, String html) {
  if (WebViewPlatform.instance == null) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: Text(
          '当前环境不支持内嵌网页预览，可切换到「源码」查看，或下载后用浏览器打开。',
          textAlign: TextAlign.center,
          style: TextStyle(color: context.palette.text3, fontSize: 13),
        ),
      ),
    );
  }
  return _SandboxedWebView(html: html);
}

/// Draws raw HTML [content] inside a sandboxed WebView (no scripts, no network, no external navigation).
class HtmlPreview extends StatelessWidget {
  const HtmlPreview({super.key, required this.content});
  final String content;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return Container(
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: palette.line),
      ),
      clipBehavior: Clip.antiAlias,
      child: htmlPreviewBuilder(context, sandboxHtml(content)),
    );
  }
}

class _SandboxedWebView extends StatefulWidget {
  const _SandboxedWebView({required this.html});
  final String html;

  @override
  State<_SandboxedWebView> createState() => _SandboxedWebViewState();
}

class _SandboxedWebViewState extends State<_SandboxedWebView> {
  late final WebViewController _controller;
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    _controller = WebViewController()
      ..setJavaScriptMode(JavaScriptMode.disabled)
      ..setBackgroundColor(Colors.white)
      ..setNavigationDelegate(NavigationDelegate(
        onNavigationRequest: (request) =>
            allowHtmlNavigation(request.url) ? NavigationDecision.navigate : NavigationDecision.prevent,
        onPageFinished: (_) {
          if (mounted && _loading) setState(() => _loading = false);
        },
        onWebResourceError: (_) {
          if (mounted && _loading) setState(() => _loading = false);
        },
      ))
      ..loadHtmlString(widget.html);
  }

  @override
  void didUpdateWidget(covariant _SandboxedWebView oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.html != widget.html) {
      setState(() => _loading = true);
      _controller.loadHtmlString(widget.html);
    }
  }

  @override
  Widget build(BuildContext context) => Stack(
        children: [
          WebViewWidget(controller: _controller),
          if (_loading) const Center(child: CircularProgressIndicator.adaptive()),
        ],
      );
}
