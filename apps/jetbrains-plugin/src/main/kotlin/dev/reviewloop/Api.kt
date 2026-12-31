package dev.reviewloop

import com.google.gson.Gson
import java.io.IOException
import java.net.URI
import java.net.URLEncoder
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.net.http.HttpResponse.BodyHandlers
import java.nio.file.Files
import java.nio.file.Path
import java.time.Duration

/** Nobody answers. */
class DaemonUnreachable : IOException("ReviewLoop is not running")

/** The daemon refused something. */
class ApiException(val status: Int, val code: String, message: String, val notice: Notice?) :
    IOException(message)

private val gson = Gson()
private val REQUEST_TIME = Duration.ofSeconds(60)

private fun encode(text: String): String = URLEncoder.encode(text, Charsets.UTF_8)

/** Where the daemon of this user says how to reach it. The same places as in packages/contracts. */
fun connectionFile(
    home: String = System.getProperty("user.home"),
    isMac: Boolean = System.getProperty("os.name").startsWith("Mac"),
    xdgDataHome: String? = System.getenv("XDG_DATA_HOME"),
): Path {
    if (isMac) return Path.of(home, "Library", "Application Support", "ReviewLoop", "daemon.json")
    val data = xdgDataHome?.takeIf { it.startsWith("/") } ?: "$home/.local/share"
    return Path.of(data, "reviewloop", "daemon.json")
}

/** The local API of ReviewLoop. Every call waits for the answer, so never call it on the UI thread. */
class Api(private val file: () -> Path = { connectionFile() }) {
    private val http: HttpClient =
        HttpClient.newBuilder()
            .version(HttpClient.Version.HTTP_1_1)
            .connectTimeout(Duration.ofSeconds(5))
            // The daemon is on this machine, whatever proxy the user has.
            .proxy(HttpClient.Builder.NO_PROXY)
            .build()

    fun jobs(): List<Job> = get<JobList>("/jobs?limit=100").items

    fun job(id: String): Job = get("/jobs/${encode(id)}")

    fun changes(id: String): Changes = get("/jobs/${encode(id)}/changes")

    fun file(id: String, commit: String, path: String): String =
        text("/jobs/${encode(id)}/file?commit=$commit&path=${encode(path)}")

    fun log(id: String, sha256: String): String = text("/jobs/${encode(id)}/logs/$sha256")

    fun start(request: Map<String, Any>): Started = post("/jobs", request)

    fun pause(id: String): Job = post("/jobs/${encode(id)}/pause")

    fun resume(id: String, remedy: Map<String, Any>?): Job =
        post("/jobs/${encode(id)}/resume", if (remedy == null) emptyMap() else mapOf("remedy" to remedy))

    fun cancel(id: String): Job = post("/jobs/${encode(id)}/cancel")

    fun accept(id: String): Job = post("/jobs/${encode(id)}/accept")

    fun answer(id: String, questionId: String, answer: Map<String, String>): Job =
        post("/jobs/${encode(id)}/questions/${encode(questionId)}/answer", answer)

    fun decide(id: String, approval: Approval, isGranted: Boolean, reason: String?): Job {
        val decision = if (isGranted) "GRANT" else "DENY"
        val body = mapOf("decision" to decision, "subjectHash" to approval.subjectHash)
        val path = "/jobs/${encode(id)}/approvals/${encode(approval.id)}"
        return post(path, if (reason == null) body else body + ("reason" to reason))
    }

    fun apply(id: String, mode: String, targetRef: String) {
        val body = mapOf("mode" to mode, "targetRef" to targetRef, "confirm" to true)
        send("/jobs/${encode(id)}/apply", body)
    }

    fun discard(id: String): Job =
        post("/jobs/${encode(id)}/discard", mapOf("branch" to "delete", "confirm" to true))

    /**
     * Reads the events after a position until the connection ends. The callback gets null when
     * everything must be loaded again. Returns the position to go on from.
     */
    fun follow(after: Long, onEvent: (Event?) -> Unit): Long {
        var last = after
        val request = request("/events").header("Last-Event-ID", "$after").GET().build()
        val response = exchange(request, BodyHandlers.ofLines())
        response.body().use { lines ->
            var isReset = false
            for (line in lines) {
                when {
                    line.startsWith("id: ") -> last = line.substring(4).toLong()
                    line == "event: reset" -> isReset = true
                    line.startsWith("data: ") -> {
                        onEvent(
                            if (isReset) null else gson.fromJson(line.substring(6), Event::class.java)
                        )
                        isReset = false
                    }
                }
            }
        }
        return last
    }

    private inline fun <reified T> get(path: String): T =
        gson.fromJson(text(path), T::class.java)

    private inline fun <reified T> post(path: String, body: Any? = null): T =
        gson.fromJson(send(path, body), T::class.java)

    private fun text(path: String): String =
        exchange(request(path).timeout(REQUEST_TIME).GET().build(), BodyHandlers.ofString()).body()

    private fun send(path: String, body: Any?): String {
        val builder = request(path).timeout(REQUEST_TIME)
        if (body == null) builder.POST(HttpRequest.BodyPublishers.noBody())
        else {
            builder.header("Content-Type", "application/json")
            builder.POST(HttpRequest.BodyPublishers.ofString(gson.toJson(body)))
        }
        return exchange(builder.build(), BodyHandlers.ofString()).body()
    }

    /** Reads the file each time, because a daemon that starts again has another port and token. */
    private fun request(path: String): HttpRequest.Builder {
        val connection =
            try {
                gson.fromJson(Files.readString(file()), Connection::class.java)
            } catch (_: Exception) {
                null
            } ?: throw DaemonUnreachable()
        return HttpRequest.newBuilder(URI("http://127.0.0.1:${connection.port}/api/v1$path"))
            .header("Authorization", "Bearer ${connection.token}")
            .header("X-ReviewLoop-Client", "jetbrains")
    }

    private fun <T> exchange(
        request: HttpRequest,
        handler: HttpResponse.BodyHandler<T>,
    ): HttpResponse<T> {
        val response =
            try {
                // An error is always text, whatever was asked for.
                http.send(request) { info ->
                    if (info.statusCode() < 400) handler.apply(info)
                    else
                        HttpResponse.BodySubscribers.mapping(
                            HttpResponse.BodySubscribers.ofString(Charsets.UTF_8)
                        ) {
                            throw problem(info.statusCode(), it)
                        }
                }
            } catch (error: IOException) {
                throw generateSequence<Throwable>(error) { it.cause }
                    .firstOrNull { it is ApiException } ?: DaemonUnreachable()
            }
        return response
    }

    private fun problem(status: Int, body: String): ApiException {
        val problem = runCatching { gson.fromJson(body, ApiProblem::class.java) }.getOrNull()
        return ApiException(
            status,
            problem?.code ?: "INTERNAL",
            problem?.message ?: "status $status",
            problem?.details?.notice,
        )
    }
}
