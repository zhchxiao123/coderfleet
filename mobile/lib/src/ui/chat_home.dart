part of 'chat_screen.dart';

/// Before a project is selected the arrow and paperclip open the project
/// picker. The project screen always waits for an explicit send.
class DraftComposer extends StatelessWidget {
  const DraftComposer({super.key, required this.input, required this.choose, required this.attach, this.setup});
  final TextEditingController input;
  final VoidCallback choose;
  final VoidCallback? attach, setup;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return SafeArea(
      top: false,
      bottom: false,
      child: Padding(
        padding: composerPadding(context, chat: true),
        child: ValueListenableBuilder<TextEditingValue>(
          valueListenable: input,
          builder: (_, value, _) => _ChatComposer(
            input: input,
            hint: '发消息',
            projectLabel: setup == null ? '选择项目' : '设置工作区',
            chooseProject: setup ?? choose,
            onAttach: attach,
            onSend: value.text.trim().isEmpty ? null : setup ?? choose,
            sendLabel: setup == null ? '选择项目并继续' : '设置工作区',
            options: [
              _chip(palette, Icons.folder_outlined, setup == null ? '选择项目' : '设置工作区', false, setup ?? choose),
            ],
          ),
        ),
      ),
    );
  }
}

/// The same text field, toolbar and send control serve drafts and live chats.
class _ChatComposer extends StatelessWidget {
  const _ChatComposer({
    required this.input,
    required this.hint,
    required this.onAttach,
    required this.options,
    required this.onSend,
    this.sendLabel = '发送',
    this.sending = false,
    this.stop,
    this.projectLabel,
    this.chooseProject,
    this.status,
    this.delivery,
    this.branch = false,
    this.above = const [],
  });
  final TextEditingController input;
  final String hint, sendLabel;
  final bool sending;
  final VoidCallback? onAttach, onSend;
  final Widget? stop;
  final String? projectLabel, status, delivery;
  final bool branch;
  final VoidCallback? chooseProject;
  final List<Widget> options, above;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    // Covered, or on the page being left: the send button and its keys do nothing (a screen reader's tap on the
    // button's old node lands here before the frame that takes it away).
    final onSend = this.onSend == null
        ? null
        : () {
            if (WorkspaceLayout.actsNow(context)) this.onSend!();
          };
    final view = View.of(context);
    final dpr = view.devicePixelRatio;
    final insets = view.viewInsets.bottom / dpr;
    final availableHeight = (view.physicalSize.height / dpr) - insets;
    final compactLines = insets > 0 && availableHeight < 520 ? 3 : 6;
    final rail = hasRail(context);
    final desktopBar = rail && !iosGlass(context);
    Widget field({bool idle = false}) => TextField(
      key: GlobalObjectKey(input),
      controller: input,
      onTapOutside: rail ? null : (_) => FocusManager.instance.primaryFocus?.unfocus(),
      textAlignVertical: TextAlignVertical.center,
      textAlign: TextAlign.start,
      minLines: 1,
      maxLines: compactLines,
      textInputAction: TextInputAction.newline,
      decoration: InputDecoration(
        hintText: idle ? null : hint,
        hint: idle ? SizedBox(width: double.infinity, child: Text('发送消息',
          textAlign: TextAlign.start,
          style: TextStyle(color: palette.text3, fontSize: 16, fontWeight: FontWeight.normal))) : null,
        hintMaxLines: 1,
        // A hidden project name must not change the height of an existing draft.
        maintainHintSize: false,
        border: InputBorder.none,
        enabledBorder: InputBorder.none,
        focusedBorder: InputBorder.none,
        filled: false,
        contentPadding: const EdgeInsets.symmetric(vertical: 6),
      ),
    );
    final send = _round(
      palette,
      !rail && !iosGlass(context) ? Icons.send_rounded : Icons.arrow_upward_rounded,
      sending ? '发送中…' : sendLabel,
      onSend,
      loading: sending,
      size: rail || iosGlass(context) ? 36 : 40,
    );
    final railContent = Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        ...above,
        field(),
        Row(
          children: [
            IconButton(
              icon: Icon(Icons.attach_file, color: palette.text2),
              tooltip: '添加附件',
              onPressed: onAttach,
              visualDensity: VisualDensity.compact,
            ),
            const SizedBox(width: 4),
            Expanded(
              child: SingleChildScrollView(
                scrollDirection: Axis.horizontal,
                child: Row(children: options),
              ),
            ),
            const SizedBox(width: 6),
            stop ?? send,
          ],
        ),
      ],
    );
    final box = desktopBar
        ? Container(
            padding: const EdgeInsets.fromLTRB(12, 8, 8, 8),
            decoration: BoxDecoration(
              color: palette.surface,
              borderRadius: BorderRadius.circular(22),
              border: Border.all(color: palette.line),
              boxShadow: [
                BoxShadow(color: Colors.black.withValues(alpha: 0.07), blurRadius: 20, offset: const Offset(0, 4)),
              ],
            ),
            child: railContent,
          )
        : TextFieldTapRegion(
            child: _PhoneComposer(composer: this, field: (idle) => field(idle: idle), send: send),
          );
    return CallbackShortcuts(
      bindings: onSend == null
          ? const {}
          : {
              const SingleActivator(LogicalKeyboardKey.enter, meta: true): onSend,
              const SingleActivator(LogicalKeyboardKey.enter, control: true): onSend,
            },
      child: box,
    );
  }
}

Widget _chipBody(Palette palette, IconData icon, String label, bool on) => Container(
  constraints: const BoxConstraints(minHeight: 30),
  padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 3),
  decoration: BoxDecoration(
    color: on ? palette.amber.withValues(alpha: 0.14) : palette.fill,
    borderRadius: BorderRadius.circular(15),
  ),
  child: Row(
    mainAxisSize: MainAxisSize.min,
    children: [
      Icon(icon, size: 15, color: on ? palette.amber : palette.text3),
      const SizedBox(width: 4),
      Text(
        label,
        style: TextStyle(fontSize: 13, color: on ? palette.amber : palette.text2, fontWeight: FontWeight.w500),
      ),
    ],
  ),
);

Widget _chip(Palette palette, IconData icon, String label, bool on, VoidCallback onTap) => Semantics(
  button: true,
  toggled: on,
  label: label,
  child: GestureDetector(onTap: onTap, child: _chipBody(palette, icon, label, on)),
);

Widget _round(
  Palette palette,
  IconData icon,
  String tooltip,
  VoidCallback? onTap, {
  bool loading = false,
  double size = 36,
}) => Tooltip(
  message: tooltip,
  child: Material(
    color: onTap == null && !loading ? palette.fill : palette.ink,
    shape: const CircleBorder(),
    child: InkWell(
      customBorder: const CircleBorder(),
      onTap: loading ? null : onTap,
      child: SizedBox(
        width: size,
        height: size,
        child: loading
            ? Center(
                child: SizedBox(
                  width: 15,
                  height: 15,
                  child: CircularProgressIndicator(strokeWidth: 2, color: palette.inkText),
                ),
              )
            : Icon(icon, size: 20, color: onTap == null ? palette.text3 : palette.inkText),
      ),
    ),
  ),
);
