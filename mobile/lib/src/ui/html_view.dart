// Interactive HTML stays in an opaque sandbox. The WebView itself loads only our wrapper.
import 'dart:convert';

// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:webview_flutter/webview_flutter.dart';

import 'theme.dart';

/// Keep in sync with node-app/ui/html-preview.html. A srcdoc frame inherits this
/// policy. No external scripts, connections, form submissions or frame URLs.
const htmlFramePolicy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; "
    "img-src data:; font-src data:; media-src data:; base-uri 'none'; form-action 'none'; frame-src 'none'";

/// Escape the entire attribute before parsing the trusted outer document. The
/// browser decodes it once, preserving the original doctype and script text.
String sandboxHtml(String content) {
  final escaped = const HtmlEscape(HtmlEscapeMode.attribute).convert(content);
  return '''<!doctype html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="$htmlFramePolicy">
<meta name="referrer" content="no-referrer">
<meta http-equiv="x-dns-prefetch-control" content="off">
<style>html,body,iframe { display:block; width:100%; height:100%; margin:0; border:0; }</style>
<iframe title="HTML 内容" sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc="$escaped"></iframe>''';
}

bool allowHtmlNavigation(String url) =>
    url == 'about:blank' || url.startsWith('about:blank#') || url == 'about:srcdoc' || url.startsWith('about:srcdoc#');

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
  return _SandboxedWebView(key: ValueKey(html), html: html);
}

/// Draws raw HTML [content] inside a sandboxed WebView (inline scripts only).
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
  const _SandboxedWebView({super.key, required this.html});
  final String html;

  @override
  State<_SandboxedWebView> createState() => _SandboxedWebViewState();
}

class _SandboxedWebViewState extends State<_SandboxedWebView> {
  final _controller = WebViewController();
  bool _loading = true;
  bool _failed = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      await _controller.setBackgroundColor(Colors.white);
      await _controller.setNavigationDelegate(NavigationDelegate(
        onNavigationRequest: (request) =>
            allowHtmlNavigation(request.url) ? NavigationDecision.navigate : NavigationDecision.prevent,
        onPageFinished: (_) {
          if (mounted && _loading) setState(() => _loading = false);
        },
        onWebResourceError: (error) {
          if (mounted && error.isForMainFrame == true) setState(() => _failed = true);
        },
      ));
      await _controller.setJavaScriptMode(JavaScriptMode.unrestricted);
      if (mounted) await _controller.loadHtmlString(widget.html);
    } catch (_) {
      if (mounted) setState(() => _failed = true);
    }
  }

  @override
  Widget build(BuildContext context) => _failed
      ? const Center(child: Text('网页预览失败，可切换到「源码」查看。', style: TextStyle(color: Colors.black87)))
      : Stack(
        children: [
          WebViewWidget(controller: _controller),
          if (_loading) const Center(child: CircularProgressIndicator.adaptive()),
        ],
      );
}
