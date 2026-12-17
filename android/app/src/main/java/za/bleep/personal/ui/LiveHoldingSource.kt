package za.bleep.personal.ui

import android.graphics.Color
import android.graphics.Paint
import android.graphics.SurfaceTexture
import android.os.Handler
import android.os.HandlerThread
import android.view.Surface
import com.pedro.library.util.sources.video.VideoSource

/** Keeps the encoder supplied with frames while the camera is closed. */
internal class LiveHoldingSource : VideoSource() {
    private var thread: HandlerThread? = null

    override fun create(width: Int, height: Int, fps: Int, rotation: Int) = true

    override fun start(surfaceTexture: SurfaceTexture) {
        if (thread != null) return
        surfaceTexture.setDefaultBufferSize(width, height)
        val surface = Surface(surfaceTexture)
        val worker = HandlerThread("BleepLive holding screen").apply { start() }
        thread = worker
        val handler = Handler(worker.looper)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.WHITE
            textAlign = Paint.Align.CENTER
            textSize = height / 13f
        }
        handler.post(object : Runnable {
            override fun run() {
                if (!surface.isValid) return
                try {
                    val canvas = surface.lockCanvas(null)
                    try {
                        canvas.drawColor(Color.rgb(5, 9, 18))
                        canvas.drawText("Broadcast paused", canvas.width / 2f, canvas.height / 2f, paint)
                    } finally {
                        surface.unlockCanvasAndPost(canvas)
                    }
                    handler.postDelayed(this, 100)
                } catch (_: RuntimeException) {
                    // The encoder is replacing or closing the surface.
                }
            }
        })
        releaseSurface = {
            handler.removeCallbacksAndMessages(null)
            handler.post { surface.release() }
            worker.quitSafely()
        }
    }

    private var releaseSurface: (() -> Unit)? = null

    override fun stop() {
        releaseSurface?.invoke()
        releaseSurface = null
        thread = null
    }

    override fun release() = stop()
    override fun isRunning() = thread != null
}
