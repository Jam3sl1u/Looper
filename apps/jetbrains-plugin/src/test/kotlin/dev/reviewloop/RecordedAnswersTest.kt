package dev.reviewloop

import com.google.gson.Gson
import org.junit.Assert.assertEquals
import org.junit.Test

class Recorded(val job: Job, val changes: Changes?, val shown: Shown) {
    class Shown(val tree: List<String>, val findings: List<String>)
}

fun recorded(name: String): Recorded =
    Recorded::class.java.getResource("/recorded/$name.json")!!.readText().let {
        Gson().fromJson(it, Recorded::class.java)
    }

/** S15: answers of the real daemon, with what the VS Code extension makes of them. */
class RecordedAnswersTest {
    private fun rows(entries: List<Entry>, depth: Int = 1): List<String> = entries.flatMap {
        listOf("${"  ".repeat(depth)}${it.label} | ${it.description}") + rows(it.children, depth + 1)
    }

    private fun check(name: String) {
        val (job, changes, shown) = recorded(name).run { Triple(job, changes, shown) }
        val tree = listOf("${titleOf(job)} | ${describe(job)}") + rows(partsOf(job, changes))
        assertEquals(shown.tree, tree)
        assertEquals(shown.findings, job.findings!!.map(::findingText))
    }

    @Test fun `a question is shown the same`() = check("question")

    @Test fun `a result is shown the same`() = check("ready")

    @Test fun `the end is shown the same`() = check("completed")
}
