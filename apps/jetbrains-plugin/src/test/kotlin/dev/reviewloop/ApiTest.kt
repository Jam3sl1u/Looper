package dev.reviewloop

import com.google.gson.Gson
import com.google.gson.JsonParser
import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import java.net.InetAddress
import java.net.InetSocketAddress
import java.nio.file.Files
import java.nio.file.Path
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

class ApiTest {
    private val server = HttpServer.create(InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0), 0)
    private val file: Path = Files.createTempFile("daemon", ".json")
    private val api = Api { file }
    private val requests = mutableListOf<String>()

    init {
        server.start()
        Files.writeString(file, """{"version":1,"port":${server.address.port},"pid":1,"token":"secret"}""")
    }

    @After
    fun stop() {
        server.stop(0)
        Files.delete(file)
    }

    private fun serve(answer: (HttpExchange, String) -> Pair<Int, String>) {
        server.createContext("/api/v1/") { exchange ->
            assertEquals("Bearer secret", exchange.requestHeaders.getFirst("Authorization"))
            assertEquals("jetbrains", exchange.requestHeaders.getFirst("X-ReviewLoop-Client"))
            val body = exchange.requestBody.readAllBytes().decodeToString()
            requests.add("${exchange.requestMethod} ${exchange.requestURI} $body")
            val (status, text) = answer(exchange, body)
            exchange.sendResponseHeaders(status, 0)
            exchange.responseBody.use { it.write(text.toByteArray()) }
        }
    }

    @Test
    fun `asks for things that are in the way, and starts with the answers`() {
        serve { _, body ->
            val accepted = JsonParser.parseString(body).asJsonObject["accept"].asJsonArray.map { it.asString }
            if ("data" in accepted) 201 to """{"jobId":"job_1","uncommittedFiles":2}"""
            else
                409 to
                    """{"code":"NOT_ACCEPTED","message":"Not accepted","details":{"notice":
                    {"kind":"DATA","key":"data","repositoryPath":"/app"}}}"""
        }
        assertNull(requestStart(api, mapOf("repoPath" to "/app")) { null })
        val started = requestStart(api, mapOf("repoPath" to "/app")) { it.kind == "DATA" }
        assertEquals(2, started!!.uncommittedFiles)
    }

    @Test
    fun `an error has the words of the daemon`() {
        serve { _, _ -> 404 to """{"code":"NOT_FOUND","message":"No such job"}""" }
        val error = assertThrows(ApiException::class.java) { api.job("job_1") }
        assertEquals("No such job", error.message)
        assertEquals(404, error.status)
    }

    @Test
    fun `sends what the user decided, and encodes names`() {
        val job = Gson().toJson(recorded("ready").job)
        serve { exchange, _ -> 200 to if ("/file" in exchange.requestURI.path) "text" else job }
        assertEquals("text", api.file("job_1", "abc", "src/a b&c.ts"))
        api.decide("job_1", Approval("apr_1", "WAIVER", emptyMap(), "hash"), true, "Old")
        assertEquals("GET /api/v1/jobs/job_1/file?commit=abc&path=src%2Fa+b%26c.ts ", requests[0])
        assertEquals(
            """POST /api/v1/jobs/job_1/approvals/apr_1 {"decision":"GRANT","subjectHash":"hash","reason":"Old"}""",
            requests[1],
        )
    }

    @Test
    fun `follows events, and says when everything must be loaded again`() {
        serve { exchange, _ ->
            assertEquals("4", exchange.requestHeaders.getFirst("Last-Event-ID"))
            200 to
                ": hello\n\nid: 5\nevent: job\ndata: {\"seq\":5,\"jobId\":\"job_1\"}\n\n" +
                    "id: 9\nevent: reset\ndata: {}\n\n"
        }
        val seen = mutableListOf<Long?>()
        assertEquals(9, api.follow(4) { seen.add(it?.seq) })
        assertEquals(listOf(5L, null), seen)
    }

    @Test
    fun `nobody there`() {
        assertThrows(DaemonUnreachable::class.java) { Api { Path.of("/missing") }.jobs() }
        server.stop(0)
        assertThrows(DaemonUnreachable::class.java) { api.jobs() }
    }

    @Test
    fun `finds the file of the daemon on each system`() {
        assertEquals(
            "/Users/me/Library/Application Support/ReviewLoop/daemon.json",
            connectionFile("/Users/me", true, null).toString(),
        )
        assertEquals(
            "/home/me/.local/share/reviewloop/daemon.json",
            connectionFile("/home/me", false, "relative").toString(),
        )
        assertEquals("/data/reviewloop/daemon.json", connectionFile("/home/me", false, "/data").toString())
    }
}
