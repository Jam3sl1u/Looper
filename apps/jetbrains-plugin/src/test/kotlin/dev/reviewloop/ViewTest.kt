package dev.reviewloop

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ViewTest {
    private val job = recorded("ready").job

    @Test
    fun `each state allows what fits`() {
        assertTrue(job.isReady)
        assertFalse(job.isWorking)
        val working = job.copy(state = "IMPLEMENTING", iteration = 2)
        assertTrue(working.isWorking)
        assertEquals("implementing, round 2 of 5", describe(working))
        assertTrue(job.copy(state = "BLOCKED").canResume)
    }

    @Test
    fun `news come once, when the user is needed`() {
        val before = job.copy(state = "FINAL_VERIFICATION")
        assertEquals("The review of feature (app) is ready.", newsOf(before, job))
        assertNull(newsOf(job, job))
        assertNull(newsOf(null, job))
        assertNull(newsOf(before, job.copy(state = "PAUSED")))
    }

    @Test
    fun `text of others is never HTML`() {
        assertEquals(" <html><img src=x>", plain("<html><img src=x>"))
        assertEquals("a b c", plain("a\nb\u202ec"))
        assertFalse(plain("\u0000<html>").startsWith("<"))
    }

    @Test
    fun `a new limit must be higher, in minutes for a time`() {
        val time = Remedy("RAISE_LIMIT", false, Limit("jobActiveTime", 3_600_000))
        assertEquals("Allow more than 60 minutes", remedyName(time))
        assertEquals("A number above 60", remedyProblem(time, "60"))
        assertNotNull(remedyProblem(time, "many"))
        assertNull(remedyProblem(time, "90"))
        assertEquals(
            mapOf("kind" to "RAISE_LIMIT", "limit" to "jobActiveTime", "value" to 5_400_000L),
            remedyRequest(time, "90"),
        )
        val retry = Remedy("RETRY", true, null)
        assertNotNull(remedyProblem(retry, ""))
        assertEquals(mapOf("kind" to "RETRY", "guidance" to "Look at a"), remedyRequest(retry, "Look at a"))
    }
}
