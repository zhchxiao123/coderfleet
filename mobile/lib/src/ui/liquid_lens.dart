import 'dart:async' show Timer;
import 'dart:math' as math;

// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter/scheduler.dart';
import 'package:flutter/services.dart';

import 'glass.dart';

/// Damped harmonic spring modeled after bilalgursen/liquid-glass (`physics.ts`).
class _Spring {
  _Spring([this.x = 0]);
  double x;
  double v = 0;

  bool step(double target, double omega, double zeta, double dt) {
    final d = x - target;
    if (zeta > 0.9995) {
      final b = v + omega * d;
      final e = math.exp(-omega * dt);
      x = target + (d + b * dt) * e;
      v = (v - omega * b * dt) * e;
    } else {
      final wd = omega * math.sqrt(1 - zeta * zeta);
      final b = (v + zeta * omega * d) / wd;
      final e = math.exp(-zeta * omega * dt);
      final cos = math.cos(wd * dt);
      final sin = math.sin(wd * dt);
      final disp = (d * cos + b * sin) * e;
      x = target + disp;
      v = e * wd * (b * cos - d * sin) - zeta * omega * disp;
    }
    final settled = (x - target).abs() < 5e-4 * math.max(1.0, target.abs()) && v.abs() < 5e-3;
    if (settled) {
      x = target;
      v = 0;
    }
    return !settled;
  }

  void snap(double value) {
    x = value;
    v = 0;
  }
}

/// Two-state liquid glass segmented/tab track:
/// - At rest: a quiet, lightweight capsule pill (zero visual clutter).
/// - On press, horizontal drag, or mid-flight travel: swells via damped springs into
///   a clear refractive native `UIGlassEffect` droplet lens with continuous scrubbing,
///   edge rubber-banding, live highlight interpolation, and per-slot haptic ticks.
class LiquidGlassTrack extends StatefulWidget {
  const LiquidGlassTrack({
    super.key,
    required this.count,
    required this.selectedIndex,
    required this.onSelected,
    required this.itemBuilder,
    required this.restingColor,
    this.height = 44,
    this.swellScaleY = 0.14,
    this.restingShadow,
    this.covered = false,
    this.reselect = false,
    this.itemKeys,
    this.itemLabels,
  });

  final int count;
  final int selectedIndex;
  final ValueChanged<int> onSelected;
  final Widget Function(BuildContext context, int index, double highlight) itemBuilder;
  final Color restingColor;
  final double height;
  final double swellScaleY;
  final List<BoxShadow>? restingShadow;
  final bool covered;

  /// A tap on the current slot still reports [onSelected]. 领航 sits on 对话, so that tap leaves it.
  final bool reselect;
  final List<Key?>? itemKeys;
  final List<String?>? itemLabels;

  @override
  State<LiquidGlassTrack> createState() => _LiquidGlassTrackState();
}

class _LiquidGlassTrackState extends State<LiquidGlassTrack> with SingleTickerProviderStateMixin {
  late final Ticker _ticker;
  late final _Spring _pos;
  final _press = _Spring(0);
  final _swellX = _Spring(0);
  final _swellY = _Spring(0);

  Duration _lastElapsed = Duration.zero;
  double _width = 0;
  bool _pressing = false;
  bool _dragging = false;
  double? _dragPos;
  int? _hoveredIndex;
  Timer? _holdTimer;

  static const _dragOmega = 26.0, _dragZeta = 0.92;
  static const _slideOmega = 16.0, _slideZeta = 0.78;
  static const _pressOmega = 16.0, _pressZeta = 0.60;
  static const _swellXOmega = 17.0, _swellXZeta = 0.48;
  static const _swellYOmega = 13.0, _swellYZeta = 0.42;

  @override
  void initState() {
    super.initState();
    _pos = _Spring(widget.selectedIndex.toDouble());
    _ticker = createTicker(_onTick);
  }

  @override
  void didUpdateWidget(LiquidGlassTrack oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.count != oldWidget.count) {
      _pos.snap(widget.selectedIndex.clamp(0, math.max(0, widget.count - 1)).toDouble());
    } else if (widget.selectedIndex != oldWidget.selectedIndex && !_dragging) {
      if (MediaQuery.disableAnimationsOf(context)) {
        _pos.snap(widget.selectedIndex.toDouble());
        _press.snap(0);
        _swellX.snap(0);
        _swellY.snap(0);
        _stopTicker();
      } else {
        _wake();
      }
    }
  }

  @override
  void dispose() {
    _holdTimer?.cancel();
    _ticker.dispose();
    super.dispose();
  }

  void _wake() {
    if (!_ticker.isActive) {
      _lastElapsed = Duration.zero;
      _ticker.start();
    }
  }

  void _stopTicker() {
    if (_ticker.isActive) _ticker.stop();
  }

  double _rubberBand(double raw) {
    final maxIdx = (widget.count - 1).toDouble();
    if (raw < 0) return raw * 0.22;
    if (raw > maxIdx) return maxIdx + (raw - maxIdx) * 0.22;
    return raw;
  }

  double _xToIndex(double dx) {
    if (_width <= 0 || widget.count <= 1) return 0;
    final slot = _width / widget.count;
    return (dx / slot) - 0.5;
  }

  int _nearestIndex(double pos) => pos.round().clamp(0, widget.count - 1);

  void _onTick(Duration elapsed) {
    final dt = _lastElapsed == Duration.zero
        ? 1 / 60
        : ((elapsed - _lastElapsed).inMicroseconds / 1e6).clamp(0.001, 0.05);
    _lastElapsed = elapsed;

    final goal = _dragging && _dragPos != null ? _rubberBand(_dragPos!) : widget.selectedIndex.toDouble();
    final posMoving = _pos.step(
      goal,
      _dragging ? _dragOmega : _slideOmega,
      _dragging ? _dragZeta : _slideZeta,
      dt,
    );
    final traveling = !_dragging && (_pos.x - goal).abs() > 0.06;
    final open = _pressing || _dragging || traveling;
    final pGoal = open ? 1.0 : 0.0;
    final pressMoving = _press.step(pGoal, _pressOmega, _pressZeta, dt);
    final sxMoving = _swellX.step(pGoal, _swellXOmega, _swellXZeta, dt);
    final syMoving = _swellY.step(pGoal, _swellYOmega, _swellYZeta, dt);

    if (mounted) setState(() {});
    if (!posMoving && !pressMoving && !sxMoving && !syMoving && !_pressing && !_dragging) {
      _stopTicker();
    }
  }

  void _startScrub(double localDx) {
    _holdTimer?.cancel();
    _holdTimer = null;
    if (widget.count <= 1 || _width <= 0) return;
    final raw = _xToIndex(localDx);
    _dragging = true;
    _pressing = true;
    _dragPos = raw;
    _hoveredIndex = _nearestIndex(raw);
    _wake();
    setState(() {});
  }

  void _updateScrub(double localDx) {
    if (!_dragging || widget.count <= 1 || _width <= 0) return;
    final raw = _xToIndex(localDx);
    _dragPos = raw;
    final next = _nearestIndex(raw);
    if (next != _hoveredIndex) {
      _hoveredIndex = next;
      HapticFeedback.selectionClick();
    }
    _wake();
  }

  void _endScrub([double velocity = 0]) {
    if (!_dragging) return;
    final base = _dragPos ?? _pos.x;
    final slot = _width > 0 ? _width / widget.count : 100.0;
    final projected = base + (velocity / slot) * 0.09;
    final target = _nearestIndex(projected);
    _dragging = false;
    _pressing = false;
    _dragPos = null;
    _hoveredIndex = null;
    if (target != widget.selectedIndex) {
      HapticFeedback.selectionClick();
      widget.onSelected(target);
    } else if (widget.reselect) {
      widget.onSelected(target);
    }
    _wake();
    setState(() {});
  }

  void _cancelScrub() {
    _holdTimer?.cancel();
    _holdTimer = null;
    if (!_dragging && !_pressing) return;
    _dragging = false;
    _pressing = false;
    _dragPos = null;
    _hoveredIndex = null;
    _wake();
    setState(() {});
  }

  void _tapItem(int index) {
    _holdTimer?.cancel();
    _holdTimer = null;
    _pressing = false;
    _dragging = false;
    _dragPos = null;
    _hoveredIndex = null;
    if (index != widget.selectedIndex) {
      HapticFeedback.selectionClick();
      widget.onSelected(index);
    } else if (widget.reselect) {
      widget.onSelected(index);
    }
    _wake();
    setState(() {});
  }

  @override
  Widget build(BuildContext context) {
    final still = MediaQuery.disableAnimationsOf(context);
    return LayoutBuilder(
      builder: (context, constraints) {
        final totalWidth = constraints.maxWidth;
        _width = totalWidth;
        final slotWidth = widget.count > 0 ? totalWidth / widget.count : totalWidth;
        final pos = still ? widget.selectedIndex.toDouble() : _pos.x;
        final p = still ? 0.0 : _press.x.clamp(0.0, 1.15);
        final sx = still ? 0.0 : _swellX.x.clamp(-0.08, 1.18);
        final sy = still ? 0.0 : _swellY.x.clamp(-0.08, 1.18);
        final liquid = !still && p > 0.03;

        final pillW = slotWidth * (1 + 0.07 * sx);
        final pillH = widget.height * (1 + widget.swellScaleY * sy);
        final centerX = (pos + 0.5) * slotWidth;
        final left = centerX - pillW / 2;
        final top = (widget.height - pillH) / 2;

        return GestureDetector(
          behavior: HitTestBehavior.opaque,
          onHorizontalDragStart: (d) => _startScrub(d.localPosition.dx),
          onHorizontalDragUpdate: (d) => _updateScrub(d.localPosition.dx),
          onHorizontalDragEnd: (d) => _endScrub(d.primaryVelocity ?? 0),
          onHorizontalDragCancel: _cancelScrub,
          child: SizedBox(
            height: widget.height,
            child: Stack(
              clipBehavior: Clip.none,
              children: [
                Positioned(
                  left: left,
                  top: top,
                  width: pillW,
                  height: pillH,
                  child: IgnorePointer(
                    child: liquid
                        ? Glass(
                            radius: pillH / 2,
                            capsule: true,
                            clear: true,
                            covered: widget.covered ? true : null,
                            child: const SizedBox.expand(),
                          )
                        : DecoratedBox(
                            decoration: ShapeDecoration(
                              shape: const StadiumBorder(),
                              color: widget.restingColor,
                              shadows: widget.restingShadow,
                            ),
                          ),
                  ),
                ),
                Row(
                  children: [
                    for (var i = 0; i < widget.count; i++)
                      Expanded(
                        child: Semantics(
                          selected: i == widget.selectedIndex,
                          button: true,
                          label: widget.itemLabels != null && i < widget.itemLabels!.length ? widget.itemLabels![i] : null,
                          child: GestureDetector(
                            key: widget.itemKeys != null && i < widget.itemKeys!.length ? widget.itemKeys![i] : null,
                            behavior: HitTestBehavior.opaque,
                            onTapDown: (_) {
                              if (still) return;
                              _holdTimer?.cancel();
                              if (i == widget.selectedIndex) {
                                _pressing = true;
                                _wake();
                                setState(() {});
                              } else {
                                _holdTimer = Timer(const Duration(milliseconds: 160), () {
                                  if (!mounted) return;
                                  HapticFeedback.selectionClick();
                                  _startScrub((i + 0.5) * slotWidth);
                                });
                              }
                            },
                            onTapUp: (_) => _tapItem(i),
                            onTapCancel: () {
                              _holdTimer?.cancel();
                              _holdTimer = null;
                              if (_pressing && !_dragging) {
                                _pressing = false;
                                _wake();
                                setState(() {});
                              }
                            },
                            child: SizedBox(
                              height: widget.height,
                              child: widget.itemBuilder(
                                context,
                                i,
                                (1 - (pos - i).abs()).clamp(0.0, 1.0),
                              ),
                            ),
                          ),
                        ),
                      ),
                  ],
                ),
              ],
            ),
          ),
        );
      },
    );
  }
}
