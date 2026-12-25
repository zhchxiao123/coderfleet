package dev.coderfleet.coderfleet_mobile

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import java.io.File
import java.io.FileInputStream
import java.util.concurrent.Executors

class MainActivity : FlutterActivity() {
    private val saveRequestCode = 9417
    private var pendingSourcePath: String? = null
    private var pendingResult: MethodChannel.Result? = null
    private val ioExecutor = Executors.newSingleThreadExecutor()
    private val mainHandler = Handler(Looper.getMainLooper())

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "coderfleet/files")
            .setMethodCallHandler { call, result ->
                if (call.method != "saveFileFromPath") {
                    result.notImplemented()
                    return@setMethodCallHandler
                }
                val path = call.argument<String>("path")
                val name = call.argument<String>("name")
                if (path.isNullOrEmpty() || name.isNullOrEmpty()) {
                    result.error("invalid_args", "缺少文件路径或文件名", null)
                    return@setMethodCallHandler
                }
                if (!File(path).isFile) {
                    result.error("missing", "文件不存在", null)
                    return@setMethodCallHandler
                }
                pendingResult?.success(false)
                pendingResult = result
                pendingSourcePath = path
                val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                    putExtra(Intent.EXTRA_TITLE, name)
                }
                startActivityForResult(intent, saveRequestCode)
            }
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode == saveRequestCode) {
            val result = pendingResult
            val sourcePath = pendingSourcePath
            pendingResult = null
            pendingSourcePath = null
            val uri: Uri? = if (resultCode == Activity.RESULT_OK) data?.data else null
            if (uri == null || sourcePath == null) {
                result?.success(false)
                return
            }
            ioExecutor.execute {
                try {
                    FileInputStream(File(sourcePath)).use { input ->
                        contentResolver.openOutputStream(uri)?.use { output ->
                            input.copyTo(output, 64 * 1024)
                            output.flush()
                        } ?: throw IllegalStateException("无法打开目标文件")
                    }
                    mainHandler.post { result?.success(true) }
                } catch (error: Exception) {
                    mainHandler.post { result?.error("save_failed", error.message ?: "保存失败", null) }
                }
            }
            return
        }
        super.onActivityResult(requestCode, resultCode, data)
    }

    override fun onDestroy() {
        ioExecutor.shutdown()
        super.onDestroy()
    }
}
