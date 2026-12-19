part of 'workbench.dart';

class _Entry {
  _Entry(this.name, this.value, {this.readOnly = false, this.stored = false});
  String name, value;
  bool readOnly, stored, removed = false, revealed = false;
}

/// Only project variables can be read back. Blank account values leave stored secrets alone.
class VariableRows {
  VariableRows({List<String> keys = const [], this.project, this.mounts}) {
    for (final key in keys) {
      rows.add(_Entry(key, '', stored: true));
    }
    for (final item in (project ?? <String, dynamic>{}).entries) {
      rows.add(_Entry(item.key, item.value));
    }
    for (final spec in mounts ?? <String>[]) {
      final ro = spec.endsWith(':ro');
      final paths = ro ? spec.substring(0, spec.length - 3) : spec;
      final split = paths.lastIndexOf(':');
      rows.add(
        _Entry(split < 0 ? paths : paths.substring(0, split), split < 0 ? '' : paths.substring(split + 1), readOnly: ro),
      );
    }
    if (rows.isEmpty) rows.add(_Entry('', ''));
  }
  final Json? project;
  final List<String>? mounts;
  final rows = <_Entry>[];
  Json values() {
    final result = <String, dynamic>{};
    final names = <String>{};
    for (final row in rows) {
      final key = row.name.trim();
      if (key.isEmpty && row.value.isEmpty) continue;
      if (!RegExp(r'^[a-zA-Z_][a-zA-Z0-9_]*$').hasMatch(key)) throw BackendError('无效的变量名 $key');
      if (!names.add(key)) throw BackendError('变量名重复：$key');
      if (row.removed) {
        result[key] = '';
      } else if (project != null || row.value.isNotEmpty) {
        result[key] = row.value;
      }
    }
    return result;
  }

  List<String> specs() {
    final result = <String>[];
    for (final row in rows) {
      final from = row.name.trim(), to = row.value.trim();
      if (from.isEmpty && to.isEmpty) continue;
      if (from.isEmpty || to.isEmpty) throw BackendError('每一行都要填服务器目录和容器路径');
      result.add('$from:$to${row.readOnly ? ":ro" : ""}');
    }
    return result;
  }

  Widget editor() => StatefulBuilder(
    builder: (context, update) => Column(
      children: [
        for (final item in rows)
          Column(
            key: ObjectKey(item),
            children: [
              Row(
                children: [
                  Expanded(
                    child: TextFormField(
                      initialValue: item.name,
                      readOnly: item.stored,
                      autocorrect: false,
                      decoration: InputDecoration(labelText: mounts != null ? '服务器目录' : '变量名'),
                      onChanged: (v) => update(() {
                        item.name = v;
                        item.revealed = false;
                      }),
                    ),
                  ),
                  IconButton(
                    tooltip: item.removed ? '撤销' : '移除',
                    icon: Icon(item.removed ? Icons.undo : Icons.remove_circle_outline),
                    onPressed: () => update(() {
                      if (item.stored) {
                        item.removed = !item.removed;
                      } else {
                        rows.remove(item);
                      }
                    }),
                  ),
                ],
              ),
              if (item.removed)
                Padding(
                  padding: const EdgeInsets.only(top: 4),
                  child: Align(
                    alignment: Alignment.centerLeft,
                    child: Text('保存时移除此变量', style: TextStyle(color: context.palette.red, fontSize: 12.5)),
                  ),
                )
              else
                TextFormField(
                  initialValue: item.value,
                  enableSuggestions: false,
                  autocorrect: false,
                  obscureText:
                      mounts == null &&
                      !item.revealed &&
                      (project == null || RegExp('KEY|TOKEN|SECRET|PASSWORD', caseSensitive: false).hasMatch(item.name)),
                  decoration: InputDecoration(
                    labelText: mounts != null
                        ? '容器路径'
                        : item.stored
                        ? '已设置，留空保持不变'
                        : '值',
                    suffixIcon: mounts != null
                        ? null
                        : IconButton(
                            tooltip: item.revealed ? '隐藏' : '显示',
                            icon: Icon(item.revealed ? Icons.visibility_off : Icons.visibility),
                            onPressed: () => update(() => item.revealed = !item.revealed),
                          ),
                  ),
                  onChanged: (v) => item.value = v,
                ),
              if (mounts != null)
                CheckboxListTile(
                  title: const Text('只读'),
                  value: item.readOnly,
                  onChanged: (v) => update(() => item.readOnly = v!),
                ),
              const SizedBox(height: 12),
            ],
          ),
        TextButton.icon(
          onPressed: () => update(() => rows.add(_Entry('', ''))),
          icon: const Icon(Icons.add),
          label: Text(mounts != null ? '添加目录' : '添加变量'),
        ),
      ],
    ),
  );
}
