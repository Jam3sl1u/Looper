package dev.reviewloop

import com.intellij.diff.DiffContentFactory
import com.intellij.diff.DiffManager
import com.intellij.diff.requests.SimpleDiffRequest
import com.intellij.ide.trustedProjects.TrustedProjects
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.application.ModalityState
import com.intellij.openapi.fileEditor.OpenFileDescriptor
import com.intellij.openapi.fileTypes.FileTypeManager
import com.intellij.openapi.fileTypes.PlainTextFileType
import com.intellij.openapi.progress.ProgressIndicator
import com.intellij.openapi.progress.Task
import com.intellij.openapi.project.Project
import com.intellij.openapi.ui.Messages
import com.intellij.testFramework.LightVirtualFile
import java.util.concurrent.atomic.AtomicReference

/** What the user can do. Everything that waits for the daemon runs in the background. */
class Actions(private val project: Project, private val api: Api = Reviews.get().api) {
    /** Asks the user while background work waits. */
    private fun ask(ask: Ask): Reply? {
        val reply = AtomicReference<Reply?>()
        ApplicationManager.getApplication()
            .invokeAndWait({ reply.set(askUser(project, ask)) }, ModalityState.nonModal())
        return reply.get()
    }

    private fun work(title: String, action: () -> Unit) {
        object : Task.Backgroundable(project, title, false) {
                override fun run(indicator: ProgressIndicator) = action()

                override fun onThrowable(error: Throwable) {
                    // Also what Git or a model said.
                    Messages.showErrorDialog(project, plain(error.message ?: "Unexpected error"), "ReviewLoop")
                }
            }
            .queue()
    }

    fun connect() = work("Starting ReviewLoop") { startDaemon() }

    fun start() {
        val path = project.basePath ?: return
        if (!TrustedProjects.isProjectTrusted(project)) {
            Messages.showInfoMessage(project, "Trust this project first.", "ReviewLoop")
            return
        }
        work("Starting a review") {
            val base =
                ask(
                    Ask(
                        title = "Review This Branch",
                        text = "Reviews the branch that is checked out, and fixes what is found on a copy.",
                        yes = "Review",
                        field = "What it will be merged into. Empty: the main branch",
                    )
                )?.text ?: return@work
            startDaemon()
            val request = buildMap<String, Any> {
                put("repoPath", path)
                if (base.isNotEmpty()) put("base", base)
                ReviewSettings.get().profile.takeIf { it.isNotBlank() }?.let { put("profile", it) }
            }
            val job = requestStart(api, request) { notice ->
                val text = noticeText(notice)
                ask(Ask(text.title, text.text, text.yes, text.no))?.isYes
            } ?: return@work
            if (job.uncommittedFiles > 0) {
                Reviews.onUi {
                    Messages.showWarningDialog(
                        project,
                        "${job.uncommittedFiles} file(s) with changes that are not committed are not reviewed.",
                        "ReviewLoop",
                    )
                }
            }
        }
    }

    fun pause(job: Job) = work("Pausing") { api.pause(job.id) }

    fun accept(job: Job) = work("Closing") { api.accept(job.id) }

    fun cancel(job: Job) = work("Cancelling") {
        val text =
            "${titleOf(job)}\n\nIt cannot be continued. What was changed so far stays on its own branch."
        if (ask(Ask("Cancel This Review?", text, "Cancel Review"))?.isYes == true) api.cancel(job.id)
    }

    fun discard(job: Job) = work("Removing") {
        val text = "Files: ${job.worktreePath ?: "-"}\nBranch: ${job.branch ?: "-"}"
        if (ask(Ask("Remove Files and Branch of This Review?", text, "Remove"))?.isYes == true) {
            api.discard(job.id)
        }
    }

    fun resume(id: String) = work("Continuing") {
        val job = api.job(id)
        if (job.state != "BLOCKED") {
            api.resume(id, null)
            return@work
        }
        val remedies = job.remedies.orEmpty().associateBy { it.kind }
        val reply =
            ask(
                Ask(
                    title = "Continue the Review",
                    text = job.reasonDetail ?: stateName(job.state),
                    yes = "Continue",
                    options = remedies.values.map { Option(it.kind, remedyName(it)) },
                    field = "New limit, or advice for the model",
                    check = { option, text -> remedyProblem(remedies[option], text) },
                )
            ) ?: return@work
        api.resume(id, remedyRequest(remedies.getValue(reply.option ?: return@work), reply.text))
    }

    fun apply(job: Job) = work("Applying") {
        if (api.job(job.id).resultCommit == null) {
            Reviews.onUi { Messages.showInfoMessage(project, "Nothing had to be changed.", "ReviewLoop") }
            return@work
        }
        val own = shortRef(job.sourceRef)
        val reply =
            ask(
                Ask(
                    title = "Apply the Result?",
                    text =
                        "Repository: ${job.repositoryPath}\n\n$own moves to the reviewed result. Your " +
                            "files change too, if it is checked out. Another branch gets one commit " +
                            "instead, and that combination was not reviewed. Nothing is pushed.",
                    yes = "Apply",
                    field = "Branch",
                    initial = own,
                    check = { _, text -> if (text.isEmpty()) "Which branch?" else null },
                )
            ) ?: return@work
        val isOwn = reply.text == own
        api.apply(
            job.id,
            if (isOwn) "fast-forward" else "cherry-pick",
            if (isOwn) job.sourceRef else "refs/heads/${reply.text}",
        )
        Reviews.onUi { com.intellij.openapi.vfs.VirtualFileManager.getInstance().asyncRefresh(null) }
    }

    fun open(job: Job, target: Target) {
        when (target) {
            is Target.ToFinding -> show("${target.finding.id}.txt", findingText(target.finding))
            is Target.ToLog -> work("Loading") { showLater("${target.name}.txt", api.log(job.id, target.sha256)) }
            is Target.ToDiff -> work("Loading") { showDiff(job, target) }
            is Target.ToQuestion -> work("Answering") { answer(job, target.question) }
            is Target.ToApproval -> work("Deciding") { decide(job, target.approval) }
        }
    }

    /** Shows the place in the content that was reviewed, so the line is right. */
    fun goToCode(id: String, finding: Finding) {
        val file = finding.file ?: return
        work("Loading") {
            val job = api.job(id)
            val commit = job.resultCommit ?: job.sourceCommit ?: return@work
            showLater(file, api.file(id, commit, file), finding.line)
        }
    }

    private fun answer(job: Job, question: Question) {
        val options = question.choices.map {
            Option(it.id, "${it.label}. ${it.consequence}", it.id == question.recommendedChoiceId)
        }
        val text = listOf(question.question, question.whyItMatters, question.context)
        val reply =
            ask(
                Ask(
                    title = "Question",
                    text = text.filter { it.isNotEmpty() }.joinToString("\n\n"),
                    yes = "Answer",
                    options = options,
                    field = "Another answer, or more about it",
                    check = { option, written ->
                        if (option == null && written.isEmpty()) "Choose or write an answer" else null
                    },
                )
            ) ?: return
        api.answer(
            job.id,
            question.id,
            buildMap {
                reply.option?.let { put("choiceId", it) }
                if (reply.text.isNotEmpty()) put("text", reply.text)
            },
        )
    }

    private fun decide(job: Job, approval: Approval) {
        val needsReason = approval.kind == "WAIVER"
        val reply =
            ask(
                Ask(
                    title = "${approvalName(approval)}?",
                    text = approvalText(approval),
                    yes = "Allow",
                    no = "Refuse",
                    field = if (needsReason) "Why is this acceptable?" else null,
                    check = { _, text ->
                        if (needsReason && text.isEmpty()) "Say why this is acceptable" else null
                    },
                )
            ) ?: return
        api.decide(job.id, approval, reply.isYes, reply.text.ifEmpty { null })
    }

    private fun showDiff(job: Job, target: Target.ToDiff) {
        // A side that does not exist, because the file was added or deleted, is empty.
        fun side(commit: String): String =
            try {
                api.file(job.id, commit, target.path)
            } catch (error: ApiException) {
                if (error.status == 404) "" else throw error
            }
        val (before, after) = side(target.from) to side(target.to)
        Reviews.onUi {
            val contents = DiffContentFactory.getInstance()
            val type = FileTypeManager.getInstance().getFileTypeByFileName(target.path.substringAfterLast('/'))
            DiffManager.getInstance()
                .showDiff(
                    project,
                    SimpleDiffRequest(
                        plain(target.path),
                        contents.create(project, before, type),
                        contents.create(project, after, type),
                        "Your Branch",
                        "With Fixes",
                    ),
                )
        }
    }

    private fun showLater(name: String, text: String, line: Int? = null) =
        Reviews.onUi { show(name, text, line) }

    /** Opens text in a read-only editor. */
    private fun show(name: String, text: String, line: Int? = null) {
        val short = name.substringAfterLast('/')
        val type =
            if (line == null) PlainTextFileType.INSTANCE
            else FileTypeManager.getInstance().getFileTypeByFileName(short)
        val file = LightVirtualFile(short, type, text.replace("\r\n", "\n")).apply { isWritable = false }
        OpenFileDescriptor(project, file, (line ?: 1) - 1, 0).navigate(true)
    }
}

/** Starts a job, and asks for each thing that the user has not decided. Null if they want none. */
fun requestStart(api: Api, request: Map<String, Any>, decide: (Notice) -> Boolean?): Started? {
    val accept = mutableListOf<String>()
    val decline = mutableListOf<String>()
    while (true) {
        try {
            return api.start(request + mapOf("accept" to accept, "decline" to decline))
        } catch (error: ApiException) {
            val notice = error.notice ?: throw error
            val isAccepted = decide(notice) ?: return null
            (if (isAccepted) accept else decline).add(notice.key)
        }
    }
}

/** What is missing for this way to go on, or null. */
fun remedyProblem(remedy: Remedy?, text: String): String? {
    if (remedy == null) return "Choose how to go on"
    val limit = remedy.limit
    if (limit != null) {
        val value = text.toLongOrNull()?.times(limit.unit)
        return if (value != null && value > limit.value) null
        else "A number above ${limit.value / limit.unit}"
    }
    return if (remedy.needsGuidance && text.isEmpty()) "Write advice for the model" else null
}

fun remedyRequest(remedy: Remedy, text: String): Map<String, Any> = buildMap {
    put("kind", remedy.kind)
    val limit = remedy.limit
    if (limit != null) {
        put("limit", limit.name)
        put("value", text.toLong() * limit.unit)
    } else if (remedy.kind == "RETRY" && text.isNotEmpty()) put("guidance", text)
}
