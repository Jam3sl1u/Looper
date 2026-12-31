package dev.reviewloop

// What this plugin shows of the answers of the daemon. Everything else in them is ignored.
// The JSON library does not know about defaults or nulls, so every field that can be missing or null
// has a type that says so. RecordedAnswersTest compares them with the real daemon.

class Connection(val version: Int, val port: Int, val token: String)

/** The daemon refused something. */
class ApiProblem(val code: String?, val message: String?, val details: Details?) {
    class Details(val notice: Notice?)
}

/** Something the user has to agree to once for each repository. */
class Notice(
    val kind: String,
    val key: String,
    val repositoryPath: String,
    val name: String?,
    val purpose: String?,
    val argv: List<String>?,
)

class JobList(val items: List<Job>)

/** A job. The parts from `resultCommit` on are missing in lists. */
data class Job(
    val id: String,
    val repositoryPath: String,
    val state: String,
    val reasonDetail: String?,
    val sourceRef: String,
    val baseRef: String,
    val sourceCommit: String?,
    val branch: String?,
    val iteration: Int,
    val maxIterations: Int,
    val lastSeq: Long,
    val finishedAt: Long?,
    val worktreePath: String?,
    val resultCommit: String?,
    val findings: List<Finding>?,
    val checks: List<Check>?,
    val approvals: List<Approval>?,
    val questions: List<Question>?,
    val remedies: List<Remedy>?,
)

data class Finding(
    val id: String,
    val status: String,
    val severity: String,
    val blocking: Boolean,
    val title: String,
    val description: String,
    val evidence: String,
    val recommendation: String,
    val file: String?,
    val line: Int?,
)

data class Check(
    val name: String,
    val required: Boolean,
    val outcome: String,
    val preExisting: Boolean,
    val logSha256: String?,
)

data class Approval(
    val id: String,
    val kind: String,
    val subject: Map<String, Any?>,
    val subjectHash: String,
)

data class Question(
    val id: String,
    val status: String,
    val question: String,
    val whyItMatters: String,
    val context: String,
    val choices: List<Choice>,
    val recommendedChoiceId: String?,
)

data class Choice(val id: String, val label: String, val consequence: String)

data class Remedy(val kind: String, val needsGuidance: Boolean, val limit: Limit?)

data class Limit(val name: String, val value: Long)

data class Changes(val from: String, val to: String, val items: List<ChangedFile>)

data class ChangedFile(val path: String, val kind: String, val lines: Int?)

class Event(val seq: Long, val jobId: String)

class Started(val jobId: String, val uncommittedFiles: Int)
