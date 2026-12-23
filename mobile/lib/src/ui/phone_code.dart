part of 'file_view.dart';

/// The code header stays in place while wide lines scroll underneath.
class _PhoneCode extends StatelessWidget {
  const _PhoneCode({required this.language, required this.source});
  final String language, source;

  @override
  Widget build(BuildContext context) {
    final p = context.palette;
    final tones = PhoneTones.of(context);
    final ios = tones.ios;
    final background = ios ? Color.lerp(tones.bar, tones.canvas, .47)! : tones.bar;
    final syntax = _spans(tones);
    return Container(
      width: double.infinity,
      margin: const EdgeInsets.symmetric(vertical: 7),
      decoration: BoxDecoration(
        color: background,
        border: ios ? Border.all(color: tones.edge) : null,
        borderRadius: BorderRadius.circular(22),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        mainAxisSize: MainAxisSize.min,
        children: [
          Padding(
            padding: const EdgeInsetsDirectional.only(start: 15, end: 3),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    language.isEmpty ? '代码' : language,
                    style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: p.text),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
                IconButton(
                  tooltip: '复制代码',
                  icon: const Icon(Icons.copy_rounded, size: 17),
                  onPressed: () async {
                    await Clipboard.setData(ClipboardData(text: source));
                    if (context.mounted) showMessage(context, '已复制代码');
                  },
                ),
              ],
            ),
          ),
          Container(
            margin: ios ? EdgeInsets.zero : const EdgeInsets.fromLTRB(4, 0, 4, 4),
            decoration: BoxDecoration(
              color: ios ? null : tones.canvas,
              borderRadius: BorderRadius.circular(16),
            ),
            child: SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              padding: EdgeInsets.fromLTRB(ios ? 15 : 12, ios ? 2 : 12, 16, ios ? 19 : 14),
              child: Text.rich(
                syntax,
                style: mono.copyWith(
                  fontSize: 13.5,
                  height: 1.6,
                  color: p.text,
                  backgroundColor: Colors.transparent,
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }

  // A light lexical accent for common snippets. Unknown and very long blocks
  // keep their original plain text. Never re-tokenize what goes to Clipboard.
  static final _tokens = RegExp(
    r'''//[^\n]*|#[^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|'''
    r'\b(?:async|await|break|case|class|const|def|else|export|false|final|for|from|func|function|if|import|in|let|new|null|return|static|switch|throw|true|var|void|while|yield)\b|\b[a-zA-Z_]\w*(?=\()',
  );

  TextSpan _spans(PhoneTones tones) {
    const supported = {
      'dart',
      'js',
      'javascript',
      'ts',
      'typescript',
      'tsx',
      'jsx',
      'python',
      'py',
      'swift',
      'go',
      'java',
      'kotlin',
      'rust',
    };
    if (source.length > 16000 || !supported.contains(language.toLowerCase())) return TextSpan(text: source);
    final keyword = Color(tones.dark ? 0xffff91d4 : 0xffb00072);
    final call = tones.ios ? Color(tones.dark ? 0xff91c9ff : 0xff006bd6) : tones.onSelection;
    final literal = Color(tones.dark ? 0xff7ce0c6 : 0xff00735a);
    final spans = <TextSpan>[];
    var end = 0;
    for (final match in _tokens.allMatches(source)) {
      if (match.start > end) spans.add(TextSpan(text: source.substring(end, match.start)));
      final value = match[0]!;
      final color = switch (value[0]) {
        '/' || '#' || '"' || "'" => literal,
        _ => source.startsWith('(', match.end) ? call : keyword,
      };
      spans.add(
        TextSpan(
          text: value,
          style: TextStyle(color: color),
        ),
      );
      end = match.end;
    }
    spans.add(TextSpan(text: source.substring(end)));
    return TextSpan(children: spans);
  }
}
