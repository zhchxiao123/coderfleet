import 'dart:async';
import 'dart:io' show Platform;
import 'package:flutter/services.dart';
import 'backend.dart';
import 'models.dart';
import 'notifications.dart';

class AppleTap {
  AppleTap._(this.profile, this.payload, this.turn, this.request, this.action, this.reply);
  final String profile, payload, turn, request, reply;
  final ApprovalAction? action;

  static AppleTap? parse(Map<Object?, Object?> input, String current) {
    String field(String key) => input[key] is String ? input[key] as String : '';
    final id = field('id');
    if (current.isEmpty || field('profile') != current || !RegExp(r'^[\w.-]{1,256}$').hasMatch(id)) return null;
    final kind = field('kind');
    final payload = switch (kind) {
      'conversation' => id,
      'task' => '${taskPrefix(current)}$id',
      'schedule' => '$schedulePayload$id',
      'lead' => '${leadPrefix(current)}$id',
      _ => null,
    };
    if (payload == null) return null;
    final turn = field('turn'), request = field('request');
    final review = kind == 'conversation' && turn.isNotEmpty && request.isNotEmpty;
    return AppleTap._(current, payload, turn, request, review ? approvalAction(field('action')) : null, field('reply'));
  }

  bool matches(ApprovalRef ref) => action != null && profile == ref.profile && payload == ref.conversation &&
      turn == ref.turn && request == ref.request;
}

class ApplePush {
  static const _channel = MethodChannel('coderfleet/apns');
  static bool get supported => Platform.isIOS;

  // The native side retains a cold-launch response until the conversation screen is listening.
  static void listen(void Function(Map<Object?, Object?>)? receive) {
    if (!supported) return;
    if (receive == null) {
      _channel.setMethodCallHandler(null);
      return;
    }
    Future<void> take() async {
      try {
        final tap = await _channel.invokeMapMethod<Object?, Object?>('takeTap');
        if (tap != null) receive(tap);
      } on MissingPluginException { /* older shell */ }
    }
    _channel.setMethodCallHandler((call) async {
      if (call.method == 'tap') await take();
    });
    unawaited(take());
  }

  static Future<Map<String, dynamic>> status(BackendClient client) async {
    final state = asMap(await client.manage('GET', 'device/apns'));
    client.applePushActive = state['available'] == true && state['enabled'] == true;
    return state;
  }

  static Future<Map<String, dynamic>> setEnabled(BackendClient client, bool enabled) async {
    final version = ++client.applePushVersion;
    if (!enabled) {
      final result = asMap(await client.manage('DELETE', 'device/apns'));
      client.applePushActive = false;
      return result;
    }
    try {
      final registration = await _channel.invokeMapMethod<String,String>('register').timeout(const Duration(seconds: 30));
      if (registration == null || version != client.applePushVersion) throw BackendError('推送注册已取消');
      final result = asMap(await client.manage('PUT', 'device/apns', body: {...registration, 'profile': client.profile.id}));
      if (version == client.applePushVersion) client.applePushActive = result['enabled'] == true;
      return result;
    } on PlatformException catch (e) {
      throw BackendError(e.code == 'denied' ? '请在系统设置中允许 CoderFleet 通知' : '注册失败，请检查网络和 App 推送签名');
    } on TimeoutException {
      throw BackendError('Apple 推送注册超时，请重试');
    } on MissingPluginException {
      throw BackendError('请更新 CoderFleet 手机端');
    }
  }

  static Future<void> refresh(BackendClient client) async {
    if (!supported || client.owner || !client.canManage) return;
    final version = client.applePushVersion;
    try {
      await status(client);
      if (client.applePushActive && version == client.applePushVersion) await setEnabled(client, true);
    } on BackendError { /* The previous registration may still work while offline. */ }
  }
}
