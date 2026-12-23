part of 'chat_screen.dart';

/// The editor stays mounted as the controls move below it, so composing text,
/// the cursor and a pending IME selection survive a change in layout.
class _PhoneComposer extends StatefulWidget {
  const _PhoneComposer({required this.composer, required this.field, required this.send});
  final _ChatComposer composer;
  final Widget Function(bool idle) field;
  final Widget send;

  @override
  State<_PhoneComposer> createState() => _PhoneComposerState();
}

class _PhoneComposerState extends State<_PhoneComposer> {
  bool editing = false;

  @override
  Widget build(BuildContext context) {
    final c = widget.composer;
    final p = context.palette;
    final ios = iosGlass(context);
    final expanded = editing || c.input.text.isNotEmpty || c.above.isNotEmpty;
    final attach = IconButton(
      constraints: const BoxConstraints.tightFor(width: 44, height: 44),
      tooltip: '添加附件',
      icon: Icon(ios ? CupertinoIcons.plus : Icons.add_rounded, size: 25),
      onPressed: c.onAttach,
    );
    final project = c.projectLabel;
    final status = c.status;
    final action = c.stop ?? widget.send;
    final projectButton = project == null
        ? null
        : TextButton.icon(
            onPressed: c.chooseProject,
            icon: Icon(ios ? CupertinoIcons.folder : Icons.folder_outlined, size: 17),
            label: Text(project, maxLines: 1, overflow: TextOverflow.ellipsis),
            style: TextButton.styleFrom(
              foregroundColor: p.text2,
              padding: const EdgeInsets.symmetric(horizontal: 8),
            ),
          );
    final body = Stack(
      alignment: expanded ? Alignment.bottomCenter : Alignment.center,
      children: [
        Padding(
          padding: EdgeInsetsDirectional.fromSTEB(
            expanded ? 12 : 44,
            expanded ? 4 : 0,
            expanded
                ? 12
                : project == null
                ? 44
                : 122,
            // Leave the Android cursor handle above the toolbar's tap targets.
            expanded ? (ios ? 44 : 60) : 0,
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              ...c.above,
              Focus(
                canRequestFocus: false,
                onFocusChange: (value) {
                  if (mounted && editing != value) setState(() => editing = value);
                },
                child: widget.field(!expanded && project == null && c.stop == null),
              ),
            ],
          ),
        ),
        Row(
          children: [
            attach,
            if (!expanded)
              const Spacer()
            else if (projectButton != null)
              Expanded(
                child: Align(alignment: AlignmentDirectional.centerStart, child: projectButton),
              )
            else
              const Spacer(),
            if (expanded && c.delivery != null)
              Padding(
                padding: const EdgeInsetsDirectional.only(end: 6),
                child: Text(
                  c.delivery!,
                  style: TextStyle(color: p.text2, fontSize: 12, fontWeight: FontWeight.w600),
                ),
              ),
            if (!expanded && projectButton != null)
              ConstrainedBox(constraints: const BoxConstraints(maxWidth: 122), child: projectButton)
            else
              SizedBox.square(dimension: 44, child: Center(child: action)),
          ],
        ),
      ],
    );
    final radius = ios ? 24.0 : (expanded ? 22.0 : 30.0);
    final animated = MediaQuery.disableAnimationsOf(context)
        ? body
        : AnimatedSize(
            duration: const Duration(milliseconds: 210),
            curve: Curves.easeOutCubic,
            alignment: Alignment.bottomCenter,
            child: body,
          );
    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        if (status != null)
          Align(
            alignment: AlignmentDirectional.centerStart,
            child: Padding(
              key: const ValueKey('send-mode'),
              padding: const EdgeInsets.fromLTRB(10, 2, 10, 2),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(c.branch ? Icons.call_split_rounded : Icons.bolt_rounded, size: 16, color: p.amber),
                  const SizedBox(width: 4),
                  Flexible(
                    child: Text(
                      status,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(color: p.amber, fontSize: 13, fontWeight: FontWeight.w600),
                    ),
                  ),
                ],
              ),
            ),
          ),
        if (status != null) const SizedBox(height: 3),
        if (ios)
          Glass(
            radius: radius,
            padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 1),
            child: animated,
          )
        else
          Material(
            color: PhoneTones.of(context).bar,
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(radius), side: BorderSide.none),
            child: Padding(padding: const EdgeInsets.all(4), child: animated),
          ),
      ],
    );
  }
}

enum _SendPage { settings, model, effort }

/// A single sheet owns its own drill-down. Re-read the live model and running
/// state when rebuilding, including while the sheet is on top of the chat.
extension _PhoneSettings on _ChatScreenState {
  String get _modelName => model.isEmpty
      ? '默认模型'
      : (models.where((item) => item.id == model).firstOrNull?.label ?? (harness ? '原模型不可用' : model));
  String get _effortName => efforts.where((item) => item.id == sentEffort).firstOrNull?.label ?? '默认';
  void _showSettings() {
    var page = _SendPage.settings;
    FocusManager.instance.primaryFocus?.unfocus();
    _phoneSheet<void>(
      context: context,
      builder: (sheet) => StatefulBuilder(
        builder: (sheet, refresh) {
          Widget options() {
            final p = sheet.palette;
            final locked = chat?.activeTurn != null || sending;
            final choosing = page != _SendPage.settings;
            final title = switch (page) {
              _SendPage.settings => '发送设置',
              _SendPage.model => '模型',
              _SendPage.effort => '思考强度',
            };
            void go(_SendPage next) => refresh(() => page = next);
            Widget row(String name, IconData icon, String value, _SendPage next) => ListTile(
              leading: Icon(icon),
              title: Text(name),
              trailing: ConstrainedBox(
                constraints: BoxConstraints(maxWidth: MediaQuery.sizeOf(sheet).width * .32),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Flexible(
                      child: Text(
                        value,
                        style: TextStyle(color: p.text2, fontSize: 14),
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                    Icon(Icons.chevron_right_rounded, color: p.text3, size: 19),
                  ],
                ),
              ),
              enabled: !locked && (next != _SendPage.model || offeredModels.isNotEmpty),
              onTap: () => go(next),
            );
            Widget choice(String id, String label) {
              final isModel = page == _SendPage.model;
              final selected = id == (isModel ? model : sentEffort);
              return ListTile(
                title: Text(label),
                trailing: selected ? Icon(Icons.check_rounded, color: p.accent) : null,
                selected: selected,
                enabled: !locked,
                onTap: () {
                  if (!mounted || chat?.activeTurn != null || sending) return;
                  if (isModel) {
                    _pickModel(id);
                  } else {
                    _pickEffort(id);
                  }
                  go(_SendPage.settings);
                },
              );
            }

            return _SheetBody(
              title: title,
              back: choosing ? () => go(_SendPage.settings) : null,
              entries: [
                if (locked && models.isNotEmpty)
                  Padding(
                    padding: const EdgeInsets.fromLTRB(16, 4, 16, 10),
                    child: Text('这一轮结束后可以切换模型和思考强度。', style: TextStyle(color: p.text2)),
                  ),
                if (page == _SendPage.model) ...[
                  if (!harness) choice('', '默认模型'),
                  for (final option in offeredModels) choice(option.id, option.label),
                ] else if (page == _SendPage.effort) ...[
                  choice('', '默认'),
                  for (final level in efforts) choice(level.id, level.label),
                ] else ...[
                  if (models.isNotEmpty)
                    _SheetGroup(
                      children: [
                        row('模型', Icons.auto_awesome_outlined, _modelName, _SendPage.model),
                        if (efforts.isNotEmpty)
                          row('思考强度', Icons.psychology_outlined, _effortName, _SendPage.effort),
                      ],
                    ),
                  _SheetGroup(
                    children: [
                      if (!manualOnly && !jobWanted && !jobOpen)
                        SwitchListTile.adaptive(
                          title: const Text('自动执行'),
                          subtitle: const Text('工具执行前不再逐项确认'),
                          value: auto,
                          onChanged: sending
                              ? null
                              : (_) {
                                  Navigator.pop(sheet);
                                  _toggleAuto();
                                },
                        ),
                      if (!jobOpen && accountType != 'droid')
                        SwitchListTile.adaptive(
                          title: const Text('独立分支'),
                          subtitle: const Text('在单独的工作目录里完成，之后决定是否合并'),
                          value: jobWanted,
                          onChanged: sending
                              ? null
                              : (_) {
                                  Navigator.pop(sheet);
                                  _toggleJob();
                                },
                        ),
                      if (jobOpen) const ListTile(leading: Icon(Icons.call_split), title: Text('正在独立分支上工作')),
                    ],
                  ),
                ],
              ],
            );
          }

          final feed = chat;
          return feed == null ? options() : ListenableBuilder(listenable: feed, builder: (_, _) => options());
        },
      ),
    );
  }
}

Future<T?> _phoneSheet<T>({required BuildContext context, required WidgetBuilder builder}) {
  final tones = PhoneTones.of(context);
  return showModalBottomSheet<T>(
    context: context,
    useSafeArea: true,
    isScrollControlled: true,
    constraints: MediaQuery.sizeOf(context).width >= 600 ? const BoxConstraints(maxWidth: 520) : null,
    backgroundColor: tones.ios ? tones.bar : tones.nav,
    barrierColor: Colors.black.withValues(alpha: tones.dark ? .48 : .28),
    shape: RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(top: Radius.circular(tones.ios ? 34 : 28)),
    ),
    clipBehavior: Clip.antiAlias,
    showDragHandle: false,
    builder: builder,
  );
}

class _SheetBody extends StatelessWidget {
  const _SheetBody({required this.title, required this.entries, this.back, this.closeLabel});
  final String title;
  final String? closeLabel;
  final List<Widget> entries;
  final VoidCallback? back;

  @override
  Widget build(BuildContext context) {
    final p = context.palette;
    final ios = iosGlass(context);
    return SafeArea(
      top: false,
      child: ConstrainedBox(
        constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * .78),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Container(
              width: 36,
              height: 4,
              margin: const EdgeInsets.symmetric(vertical: 10),
              decoration: ShapeDecoration(
                shape: const StadiumBorder(),
                color: p.text3.withValues(alpha: .35),
              ),
            ),
            Row(
              children: [
                if (back != null) BackButton(onPressed: back) else SizedBox(width: ios ? 64 : 22),
                Expanded(
                  child: Text(
                    title,
                    textAlign: ios ? TextAlign.center : TextAlign.start,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(color: p.text, fontSize: ios ? 18 : 21, fontWeight: FontWeight.w600),
                  ),
                ),
                if (closeLabel != null)
                  IconButton(
                    tooltip: closeLabel,
                    onPressed: () => Navigator.pop(context),
                    icon: const Icon(Icons.close_rounded, size: 21),
                  )
                else
                  TextButton(onPressed: () => Navigator.pop(context), child: const Text('完成')),
                const SizedBox(width: 10),
              ],
            ),
            Flexible(
              child: ListView(
                key: ValueKey(title),
                padding: const EdgeInsets.fromLTRB(16, 10, 16, 12),
                shrinkWrap: true,
                children: entries,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _SheetGroup extends StatelessWidget {
  const _SheetGroup({required this.children});
  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    if (children.isEmpty) return const SizedBox.shrink();
    final tones = PhoneTones.of(context);
    return Padding(
      padding: const EdgeInsets.only(bottom: 14),
      child: Material(
        color: tones.surface,
        borderRadius: BorderRadius.circular(21),
        clipBehavior: Clip.antiAlias,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            for (final (index, item) in children.indexed) ...[
              if (index > 0) Divider(height: 1, indent: 16, color: tones.edge),
              item,
            ],
          ],
        ),
      ),
    );
  }
}
