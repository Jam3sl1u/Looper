package dev.reviewloop

import com.intellij.notification.NotificationGroupManager
import com.intellij.notification.NotificationType
import com.intellij.openapi.Disposable
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.components.Service
import com.intellij.openapi.components.service
import com.intellij.openapi.diagnostic.logger
import com.intellij.openapi.util.Disposer
import com.intellij.openapi.util.text.StringUtil
import com.intellij.util.concurrency.AppExecutorUtil
import java.io.IOException
import java.io.UncheckedIOException
import java.util.concurrent.CopyOnWriteArrayList

private const val RETRY_MS = 3000L

/** The jobs of the daemon in memory. One for the whole IDE, whatever number of windows it has. */
@Service(Service.Level.APP)
class Reviews : Disposable {
    val api = Api()
    private val listeners = CopyOnWriteArrayList<() -> Unit>()
    private var isStarted = false
    @Volatile private var isDisposed = false
    private var worker: Thread? = null

    /** Newest first. Null while nothing answers. */
    @Volatile
    var jobs: List<Job>? = null
        private set

    /** Called on any thread after something changed. */
    fun listen(parent: Disposable, listener: () -> Unit) {
        listeners.add(listener)
        Disposer.register(parent) { listeners.remove(listener) }
        start()
    }

    @Synchronized
    private fun start() {
        if (isStarted) return
        isStarted = true
        worker = Thread(::run, "ReviewLoop events").apply {
            isDaemon = true
            start()
        }
    }

    private fun run() {
        while (!isDisposed) {
            try {
                var after = load()
                while (!isDisposed) after = api.follow(after, ::onEvent)
            } catch (_: InterruptedException) {
                continue
            } catch (error: Exception) {
                // A stream that breaks is an UncheckedIOException.
                if (error !is IOException && error !is UncheckedIOException) {
                    logger<Reviews>().warn(error)
                }
            }
            if (isDisposed) return
            if (jobs != null) publish(null)
            try {
                Thread.sleep(RETRY_MS)
            } catch (_: InterruptedException) {
                continue
            }
        }
    }

    private fun load(): Long {
        val loaded = api.jobs()
        publish(loaded)
        return loaded.maxOfOrNull { it.lastSeq } ?: 0
    }

    private fun onEvent(event: Event?) {
        if (event == null) {
            load()
            return
        }
        val known = jobs.orEmpty()
        val before = known.find { it.id == event.jobId }
        // One request answers for all events up to now.
        if (before != null && before.lastSeq >= event.seq) return
        val job = api.job(event.jobId)
        publish(
            if (before == null) listOf(job) + known else known.map { if (it.id == job.id) job else it }
        )
        newsOf(before, job)?.let(::notify)
    }

    private fun publish(next: List<Job>?) {
        jobs = next
        for (listener in listeners) listener()
    }

    private fun notify(text: String) {
        NotificationGroupManager.getInstance()
            .getNotificationGroup("ReviewLoop")
            // Notifications are HTML, and the name of a branch can contain anything.
            .createNotification(StringUtil.escapeXmlEntities(text), NotificationType.INFORMATION)
            .notify(null)
    }

    override fun dispose() {
        isDisposed = true
        worker?.interrupt()
    }

    companion object {
        fun get(): Reviews = service()

        /** Runs work that waits for the daemon outside of the UI thread. */
        fun background(work: () -> Unit) {
            AppExecutorUtil.getAppExecutorService().execute(work)
        }

        fun onUi(work: () -> Unit) {
            ApplicationManager.getApplication().invokeLater(work)
        }
    }
}
