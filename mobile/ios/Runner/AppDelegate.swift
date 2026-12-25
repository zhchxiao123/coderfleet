import Flutter
import UIKit
import UserNotifications
// FlutterLocalNotificationsPlugin.setPluginRegistrantCallback, for the notification buttons.
import flutter_local_notifications

@main
@objc class AppDelegate: FlutterAppDelegate, FlutterImplicitEngineDelegate {
  private var pushChannel: FlutterMethodChannel?
  private var fileSaver: NativeFileSaver?
  private var pendingTap: [String: String]?
  private var registering: FlutterResult?

  private func installPushChannel(_ messenger: FlutterBinaryMessenger) {
    let channel = FlutterMethodChannel(name: "coderfleet/apns", binaryMessenger: messenger)
    pushChannel = channel
    channel.setMethodCallHandler { [weak self] call, result in
      guard let self else { result(nil); return }
      switch call.method {
      case "takeTap":
        let tap = self.pendingTap
        self.pendingTap = nil
        result(tap)
      case "register":
        self.registering?(FlutterError(code: "replaced", message: nil, details: nil))
        self.registering = result
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { allowed, _ in
          DispatchQueue.main.async {
            if allowed {
              UIApplication.shared.registerForRemoteNotifications()
            } else {
              self.finishRegistration(FlutterError(code: "denied", message: nil, details: nil))
            }
          }
        }
      default: result(FlutterMethodNotImplemented)
      }
    }
  }

  private func finishRegistration(_ response: Any) {
    let callback = registering
    registering = nil
    callback?(response)
  }

  // Development-signed Release builds may also use the sandbox. App Store and TestFlight
  // packages without an embedded development profile use production.
  private var pushEnvironment: String {
    if let url = Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision"),
       let data = try? Data(contentsOf: url),
       let start = data.range(of: Data("<plist".utf8)),
       let end = data.range(of: Data("</plist>".utf8)), start.lowerBound < end.upperBound,
       let profile = try? PropertyListSerialization.propertyList(from: data[start.lowerBound..<end.upperBound], format: nil) as? [String: Any],
       let entitlements = profile["Entitlements"] as? [String: Any],
       let env = entitlements["aps-environment"] as? String { return env }
    #if DEBUG
    return "development"
    #else
    return "production"
    #endif
  }

  override func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
    super.application(application, didRegisterForRemoteNotificationsWithDeviceToken: deviceToken)
    let token = deviceToken.map { String(format: "%02x", $0) }.joined()
    finishRegistration(["token": token, "environment": pushEnvironment])
  }

  override func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
    super.application(application, didFailToRegisterForRemoteNotificationsWithError: error)
    finishRegistration(FlutterError(code: "registration", message: nil, details: nil))
  }

  override func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                       withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
    if notification.request.trigger is UNPushNotificationTrigger { completionHandler([]); return }
    super.userNotificationCenter(center, willPresent: notification, withCompletionHandler: completionHandler)
  }

  override func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                       withCompletionHandler completionHandler: @escaping () -> Void) {
    let request = response.notification.request
    guard request.trigger is UNPushNotificationTrigger,
          var info = request.content.userInfo["cf"] as? [String: String] else {
      super.userNotificationCenter(center, didReceive: response, withCompletionHandler: completionHandler)
      return
    }
    if response.actionIdentifier != UNNotificationDismissActionIdentifier {
      // The action comes from iOS, never from the server payload.
      info["action"] = response.actionIdentifier
      info["reply"] = (response as? UNTextInputNotificationResponse)?.userText
      pendingTap = info
      pushChannel?.invokeMethod("tap", arguments: nil)
    }
    completionHandler()
  }

  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    // Taps on notifications (flutter_local_notifications) reach the app through this delegate.
    UNUserNotificationCenter.current().delegate = self
    // 批准 / 拒绝 / 回复 on a notification run in a background Flutter engine the plugin starts; it needs the plugins
    // (the keychain, notifications) registered there too, or the plugin calls a callback that was never set.
    FlutterLocalNotificationsPlugin.setPluginRegistrantCallback { registry in
      GeneratedPluginRegistrant.register(with: registry)
    }
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  func didInitializeImplicitFlutterEngine(_ engineBridge: FlutterImplicitEngineBridge) {
    GeneratedPluginRegistrant.register(with: engineBridge.pluginRegistry)
    installPushChannel(engineBridge.applicationRegistrar.messenger())
    let saver = NativeFileSaver()
    fileSaver = saver
    saver.install(messenger: engineBridge.applicationRegistrar.messenger())
    let glassFactory = NativeGlassFactory()
    engineBridge.applicationRegistrar.register(glassFactory, withId: "coderfleet/glass")
    engineBridge.applicationRegistrar.register(glassFactory, withId: "coderfleet/tab-glass")
    let channel = FlutterEventChannel(
      name: "coderfleet/transparency", binaryMessenger: engineBridge.applicationRegistrar.messenger())
    channel.setStreamHandler(TransparencySettings())
  }
}

/// Exports a downloaded temporary file directly via UIDocumentPickerViewController without loading it into memory.
private final class NativeFileSaver: NSObject, UIDocumentPickerDelegate {
  private var pendingResult: FlutterResult?

  func install(messenger: FlutterBinaryMessenger) {
    let channel = FlutterMethodChannel(name: "coderfleet/files", binaryMessenger: messenger)
    channel.setMethodCallHandler { [weak self] call, result in
      guard let self else { result(false); return }
      guard call.method == "saveFileFromPath",
            let args = call.arguments as? [String: Any],
            let path = args["path"] as? String, !path.isEmpty else {
        result(FlutterMethodNotImplemented)
        return
      }
      DispatchQueue.main.async {
        self.exportFile(at: URL(fileURLWithPath: path), result: result)
      }
    }
  }

  private func topViewController() -> UIViewController? {
    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    let root = scenes.flatMap { $0.windows }.first(where: { $0.isKeyWindow })?.rootViewController
      ?? scenes.flatMap { $0.windows }.first?.rootViewController
    var current = root
    while let presented = current?.presentedViewController {
      current = presented
    }
    return current
  }

  private func exportFile(at url: URL, result: @escaping FlutterResult) {
    guard FileManager.default.fileExists(atPath: url.path) else {
      result(FlutterError(code: "missing", message: "文件不存在", details: nil))
      return
    }
    guard let presenter = topViewController() else {
      result(FlutterError(code: "no_presenter", message: "无法打开保存界面", details: nil))
      return
    }
    pendingResult?(false)
    pendingResult = result
    let picker = UIDocumentPickerViewController(forExporting: [url], asCopy: true)
    picker.delegate = self
    picker.shouldShowFileExtensions = true
    presenter.present(picker, animated: true)
  }

  func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
    let callback = pendingResult
    pendingResult = nil
    callback?(!urls.isEmpty)
  }

  func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
    let callback = pendingResult
    pendingResult = nil
    callback?(false)
  }
}

// Flutter keeps controls, focus, and accessibility actions. Only the material
// behind them is a platform view, so UIKit can sample scrolling Flutter layers.
private final class NativeGlassFactory: NSObject, FlutterPlatformViewFactory {
  func createArgsCodec() -> FlutterMessageCodec & NSObjectProtocol {
    FlutterStandardMessageCodec.sharedInstance()
  }

  func create(withFrame frame: CGRect, viewIdentifier viewId: Int64, arguments args: Any?) -> FlutterPlatformView {
    if let dict = args as? [String: Any] {
      let dark = dict["dark"] as? Bool ?? false
      let radius = (dict["radius"] as? NSNumber)?.doubleValue ?? 0
      let clear = dict["clear"] as? Bool ?? false
      let tintArgb = (dict["tint"] as? NSNumber)?.uint32Value
      return NativeGlass(frame: frame, dark: dark, radius: CGFloat(radius), clear: clear, tintArgb: tintArgb)
    }
    return NativeGlass(frame: frame, dark: args as? Bool ?? false, radius: 0, clear: false, tintArgb: nil)
  }
}

private func colorFromArgb(_ argb: UInt32) -> UIColor {
  let a = CGFloat((argb >> 24) & 0xff) / 255.0
  let r = CGFloat((argb >> 16) & 0xff) / 255.0
  let g = CGFloat((argb >> 8) & 0xff) / 255.0
  let b = CGFloat(argb & 0xff) / 255.0
  return UIColor(red: r, green: g, blue: b, alpha: a)
}

private final class NativeGlass: NSObject, FlutterPlatformView {
  private let rootView: UIView

  init(frame: CGRect, dark: Bool, radius: CGFloat, clear: Bool, tintArgb: UInt32?) {
    if #available(iOS 26.0, *) {
      let effect = UIGlassEffect(style: clear ? .clear : .regular)
      if let tintArgb {
        effect.tintColor = colorFromArgb(tintArgb)
      }
      let glass = UIVisualEffectView(effect: effect)
      glass.cornerConfiguration = radius > 0 ? .capsule(maximumRadius: radius) : .capsule()
      glass.frame = frame
      glass.overrideUserInterfaceStyle = dark ? .dark : .light
      glass.isUserInteractionEnabled = false
      glass.accessibilityElementsHidden = true
      rootView = glass
    } else {
      rootView = FallbackGlassView(frame: frame, dark: dark, radius: radius, clear: clear, tintArgb: tintArgb)
    }
    super.init()
  }

  func view() -> UIView { rootView }
}

// On iOS 15–18, wrap UIBlurEffect in a shadow container so light-mode pills
// keep a crisp lifted silhouette without clipping the drop shadow.
private final class FallbackGlassView: UIView {
  private let blur: UIVisualEffectView
  private let radius: CGFloat

  init(frame: CGRect, dark: Bool, radius: CGFloat, clear: Bool, tintArgb: UInt32?) {
    self.radius = radius
    let style: UIBlurEffect.Style = clear ? .systemUltraThinMaterial : .systemChromeMaterial
    self.blur = UIVisualEffectView(effect: UIBlurEffect(style: style))
    super.init(frame: frame)
    backgroundColor = .clear
    isUserInteractionEnabled = false
    accessibilityElementsHidden = true

    layer.shadowColor = UIColor.black.cgColor
    layer.shadowOpacity = dark ? 0.30 : 0.08
    layer.shadowRadius = 14
    layer.shadowOffset = CGSize(width: 0, height: 5)

    blur.overrideUserInterfaceStyle = dark ? .dark : .light
    blur.isUserInteractionEnabled = false
    blur.accessibilityElementsHidden = true
    blur.clipsToBounds = true
    blur.layer.cornerCurve = .continuous
    blur.layer.borderWidth = 0.75
    blur.layer.borderColor = (dark ? UIColor.white.withAlphaComponent(0.20) : UIColor.white.withAlphaComponent(0.82)).cgColor
    if let tintArgb {
      blur.contentView.backgroundColor = colorFromArgb(tintArgb)
    }
    addSubview(blur)
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  override func layoutSubviews() {
    super.layoutSubviews()
    blur.frame = bounds
    let halfMin = min(bounds.width, bounds.height) * 0.5
    let corner = radius > 0 ? min(radius, halfMin) : halfMin
    blur.layer.cornerRadius = corner
    layer.shadowPath = UIBezierPath(roundedRect: bounds, cornerRadius: corner).cgPath
  }
}

private final class TransparencySettings: NSObject, FlutterStreamHandler {
  private var observer: NSObjectProtocol?

  func onListen(withArguments arguments: Any?, eventSink events: @escaping FlutterEventSink) -> FlutterError? {
    events(UIAccessibility.isReduceTransparencyEnabled)
    observer = NotificationCenter.default.addObserver(
      forName: UIAccessibility.reduceTransparencyStatusDidChangeNotification, object: nil, queue: .main
    ) { _ in events(UIAccessibility.isReduceTransparencyEnabled) }
    return nil
  }

  func onCancel(withArguments arguments: Any?) -> FlutterError? {
    if let observer { NotificationCenter.default.removeObserver(observer) }
    observer = nil
    return nil
  }
}
