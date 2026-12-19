// Same Material library as the file page.
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:video_player/video_player.dart';

import '../video_source.dart';

/// The file page owns the player and the temporary URL. Loading metadata never starts playback.
class VideoView extends StatefulWidget {
  const VideoView({super.key, required this.source});
  final VideoSource source;

  @override
  State<VideoView> createState() => _VideoViewState();
}

class _VideoViewState extends State<VideoView> {
  VideoSession? session;
  VideoPlayerController? player;
  late Future<void> ready = _load();

  Future<void> _load() async {
    player?.dispose();
    player = null;
    session?.close();
    session = null;
    final stream = await widget.source.open();
    if (!mounted) return stream.close();
    session = stream;
    final controller = VideoPlayerController.networkUrl(stream.url);
    player = controller;
    await controller.initialize().timeout(const Duration(seconds: 45));
  }

  void _retry() => setState(() => ready = _load());

  @override
  void dispose() {
    player?.dispose();
    session?.close();
    super.dispose();
  }

  String _time(Duration duration) => '${duration.inMinutes}:${(duration.inSeconds % 60).toString().padLeft(2, '0')}';

  @override
  Widget build(BuildContext context) {
    final failed = Center(child: Padding(
      padding: const EdgeInsets.all(24),
      child: Column(mainAxisSize: MainAxisSize.min, children: [
        const Text('视频无法播放，请检查连接或下载后用其他播放器打开。', textAlign: TextAlign.center),
        const SizedBox(height: 12),
        OutlinedButton(onPressed: _retry, child: const Text('重试')),
      ]),
    ));
    return FutureBuilder<void>(future: ready, builder: (context, snapshot) {
      if (snapshot.hasError) return failed;
      if (snapshot.connectionState != ConnectionState.done) return const Center(child: CircularProgressIndicator.adaptive());
      final controller = player!;
      return ValueListenableBuilder<VideoPlayerValue>(
        valueListenable: controller,
        child: VideoPlayer(controller),
        builder: (context, value, video) {
          if (value.hasError) return failed;
          return ColoredBox(color: Colors.black, child: SafeArea(child: Column(children: [
            Expanded(child: GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTap: value.isPlaying ? controller.pause : controller.play,
              child: Stack(alignment: Alignment.center, children: [
                Center(child: AspectRatio(aspectRatio: value.aspectRatio, child: video)),
                if (value.isBuffering) const CircularProgressIndicator.adaptive(),
              ]),
            )),
            Row(children: [
              IconButton(
                tooltip: value.isPlaying ? '暂停' : '播放',
                icon: Icon(value.isPlaying ? Icons.pause : Icons.play_arrow, color: Colors.white),
                onPressed: value.isPlaying ? controller.pause : controller.play,
              ),
              Expanded(child: VideoProgressIndicator(controller, allowScrubbing: true, padding: const EdgeInsets.symmetric(vertical: 20))),
              Padding(padding: const EdgeInsets.symmetric(horizontal: 12), child: Text(
                '${_time(value.position)} / ${_time(value.duration)}',
                style: const TextStyle(color: Colors.white, fontSize: 12, fontFeatures: [FontFeature.tabularFigures()]),
              )),
            ]),
          ])));
        },
      );
    });
  }
}
