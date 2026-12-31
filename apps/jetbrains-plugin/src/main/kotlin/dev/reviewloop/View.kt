package dev.reviewloop

import com.google.gson.Gson

/** What a double-click on an entry opens. */
sealed interface Target {
    data class ToQuestion(val question: Question) : Target

    data class ToApproval(val approval: Approval) : Target

    data class ToFinding(val finding: Finding) : Target

    data class ToLog(val sha256: String, val name: String) : Target

    data class ToDiff(val from: String, val to: String, val path: String) : Target
}

/** An entry of the tree. */
class Entry(
    val key: String,
    val label: String,
    val description: String = "",
    val target: Target? = null,
    val children: List<Entry> = emptyList(),
)

private val NOT_WORKING =
    setOf(
        "AWAITING_HUMAN_INPUT",
        "AWAITING_APPROVAL",
        "PAUSED",
        "RATE_LIMITED",
        "BLOCKED",
        "READY_TO_MERGE",
        "STALE",
        "COMPLETED",
        "FAILED",
        "CANCELLED",
    )
private val NEEDS_USER =
    setOf("AWAITING_HUMAN_INPUT", "AWAITING_APPROVAL", "BLOCKED", "READY_TO_MERGE", "STALE", "FAILED")
private val STATE_NAMES =
    mapOf(
        "AWAITING_HUMAN_INPUT" to "has a question for you",
        "AWAITING_APPROVAL" to "needs your approval",
        "BLOCKED" to "needs your help",
        "READY_TO_MERGE" to "ready",
        "STALE" to "out of date, because a branch moved",
    )
private val APPROVAL_NAMES =
    mapOf(
        "COMMAND" to "Run a new command",
        "SCOPE" to "Change more files than planned",
        "WAIVER" to "Accept that a required check fails",
        "NETWORK" to "Let a command use the network",
        "WEAKER_SANDBOX" to "Run with a weaker sandbox",
        "PAID_OVERAGE" to "Pay beyond your plan",
    )
private const val MINUTE = 60_000L

val Job.isWorking: Boolean
    get() = state !in NOT_WORKING

val Job.canResume: Boolean
    get() = state in setOf("PAUSED", "BLOCKED", "RATE_LIMITED")

val Job.isReady: Boolean
    get() = state == "READY_TO_MERGE"

fun words(name: String): String = name.lowercase().replace('_', ' ')

fun stateName(state: String): String = STATE_NAMES[state] ?: words(state)

fun approvalName(approval: Approval): String = APPROVAL_NAMES[approval.kind] ?: words(approval.kind)

fun approvalText(approval: Approval): String =
    approval.subject.entries.joinToString("\n") { (name, value) ->
        "$name: ${value as? String ?: Gson().toJson(value)}"
    }

fun shortRef(ref: String): String = ref.replace(Regex("^refs/(heads|remotes|tags)/"), "")

fun titleOf(job: Job): String =
    "${shortRef(job.sourceRef)} (${job.repositoryPath.substringAfterLast('/')})"

fun describe(job: Job): String =
    stateName(job.state) +
        if (job.isWorking && job.iteration > 0) ", round ${job.iteration} of ${job.maxIterations}"
        else ""

/** Text of a notification, if the user should know that the job got into this state. */
fun newsOf(before: Job?, job: Job): String? {
    if (before == null || before.state == job.state || job.state !in NEEDS_USER) return null
    val verb = if (job.isReady || job.state == "STALE") "is " else ""
    return "The review of ${titleOf(job)} $verb${stateName(job.state)}."
}

fun remedyName(remedy: Remedy): String {
    val limit = remedy.limit
    if (limit != null) {
        val now = if (limit.isTime) "${limit.value / MINUTE} minutes" else "${limit.value}"
        return "Allow more than $now"
    }
    return when (remedy.kind) {
        "ALLOW_OVERAGE" -> "Pay beyond your plan"
        "DISCARD_PARTIAL_WORK" -> "Give up what is in the worktree (a copy is kept)"
        else ->
            if (remedy.needsGuidance) "Try again with advice"
            else "The problem is solved, try again"
    }
}

val Limit.isTime: Boolean
    get() = name == "jobActiveTime"

/** The unit that people type a limit in. */
val Limit.unit: Long
    get() = if (isTime) MINUTE else 1

private fun group(key: String, label: String, children: List<Entry>): List<Entry> =
    if (children.isEmpty()) emptyList()
    else listOf(Entry(key, label, "${children.size}", children = children))

/** What is inside of a job. */
fun partsOf(job: Job, changes: Changes?): List<Entry> = buildList {
    job.reasonDetail?.let { add(Entry("reason", it)) }
    for (question in job.questions.orEmpty()) {
        if (question.status == "OPEN") {
            add(Entry(question.id, question.question, "question", Target.ToQuestion(question)))
        }
    }
    for (approval in job.approvals.orEmpty()) {
        val target = Target.ToApproval(approval)
        add(Entry(approval.id, approvalName(approval), "needs your approval", target))
    }
    addAll(
        group(
            "findings",
            "Findings",
            job.findings.orEmpty().map {
                val status = "${words(it.severity)}, ${words(it.status)}"
                Entry(it.id, "${it.id} ${it.title}", status, Target.ToFinding(it))
            },
        )
    )
    addAll(
        group(
            "checks",
            "Checks",
            job.checks.orEmpty().map { check ->
                val notes = buildList {
                    add(words(check.outcome))
                    if (!check.required) add("optional")
                    if (check.preExisting) add("failed before the review too")
                }
                val target = check.logSha256?.let { Target.ToLog(it, check.name) }
                Entry("check/${check.name}", check.name, notes.joinToString(), target)
            },
        )
    )
    if (changes != null) {
        val files =
            changes.items.map {
                val size = if (it.lines == null) it.kind else "${it.kind}, ${it.lines} line(s)"
                val target = Target.ToDiff(changes.from, changes.to, it.path)
                Entry("file/${it.path}", it.path, size, target)
            }
        addAll(group("files", "Changed files", files))
    }
}

fun findingText(finding: Finding): String =
    listOfNotNull(
            "${finding.id}  ${finding.title}",
            "${finding.severity}, ${finding.status}${if (finding.blocking) ", blocking" else ""}",
            finding.file?.let { if (finding.line == null) it else "$it:${finding.line}" },
            "",
            finding.description,
            "",
            "Evidence",
            finding.evidence,
            "",
            "Recommended",
            finding.recommendation,
            "",
        )
        .joinToString("\n")

/**
 * Text of others, for a component of Swing. Those show text as HTML when it starts with `<html>`,
 * and could then load pictures from anywhere.
 */
fun plain(text: String): String {
    val visible = text.replace(Regex("[\\p{Cc}\\u202a-\\u202e\\u2066-\\u2069]"), " ")
    return if (visible.startsWith("<")) " $visible" else visible
}

class NoticeText(val title: String, val text: String, val yes: String, val no: String?)

/** What the user has to know before they agree. */
fun noticeText(notice: Notice): NoticeText =
    when (notice.kind) {
        "DATA" ->
            NoticeText(
                "Send Code to OpenAI and Anthropic?",
                "Code of ${notice.repositoryPath} will be sent to OpenAI and Anthropic.\n\n" +
                    "Their programs run here with your logins, and may read and send any file of the " +
                    "repository. The terms of your accounts apply. You need the right to share this " +
                    "code. ReviewLoop removes known kinds of secrets from its logs, but cannot find " +
                    "all of them.",
                "Send Code",
                null,
            )
        "NO_CHECKS" ->
            NoticeText(
                "Review Without Tests?",
                "No required check is configured for ${notice.repositoryPath}.\n\nWithout tests or " +
                    "a build, nothing but the opinion of the models says that a fix works.",
                "Review Without Tests",
                null,
            )
        else ->
            NoticeText(
                "Run a Command of the Repository?",
                "The repository ${notice.repositoryPath} proposes the ${notice.purpose} " +
                    "\"${notice.name}\":\n\n${Gson().toJson(notice.argv)}\n\nIt would run in every " +
                    "review of this repository, in the sandbox, without network.",
                "Run It",
                "Do Not Run It",
            )
    }
