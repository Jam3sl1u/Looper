package dev.reviewloop

import com.intellij.execution.configurations.GeneralCommandLine
import com.intellij.execution.process.CapturingProcessHandler
import com.intellij.openapi.application.PathManager
import com.intellij.openapi.components.PersistentStateComponent
import com.intellij.openapi.components.Service
import com.intellij.openapi.components.SettingsCategory
import com.intellij.openapi.components.State
import com.intellij.openapi.components.Storage
import com.intellij.openapi.components.service
import com.intellij.openapi.options.BoundConfigurable
import com.intellij.openapi.ui.DialogPanel
import com.intellij.ui.dsl.builder.AlignX
import com.intellij.ui.dsl.builder.bindText
import com.intellij.ui.dsl.builder.panel
import com.intellij.util.execution.ParametersListUtil
import java.io.IOException

private const val START_MS = 30_000

/** Settings of the user. A project cannot change them, because the command is run. */
@Service(Service.Level.APP)
@State(
    name = "ReviewLoop",
    storages = [Storage("reviewloop.xml")],
    category = SettingsCategory.TOOLS,
)
class ReviewSettings : PersistentStateComponent<ReviewSettings.Values> {
    class Values(var command: String = "reviewloop", var profile: String = "")

    private var values = Values()

    override fun getState(): Values = values

    override fun loadState(state: Values) {
        values = state
    }

    companion object {
        fun get(): Values = service<ReviewSettings>().values
    }
}

class ReviewConfigurable : BoundConfigurable("ReviewLoop") {
    override fun createPanel(): DialogPanel = panel {
        val values = ReviewSettings.get()
        row("Command:") {
            textField()
                .bindText(values::command)
                .align(AlignX.FILL)
                .comment(
                    "How to run ReviewLoop, such as: node /path/to/Looper/apps/cli/dist/main.js. " +
                        "Used only to start it in the background."
                )
        }
        row("Profile:") {
            textField()
                .bindText(values::profile)
                .comment("Such as standard, quick or deep. Empty: what your configuration says.")
        }
    }
}

/** Starts the daemon. Does nothing if it runs. Waits for it, so never call it on the UI thread. */
fun startDaemon() {
    val command = ParametersListUtil.parse(ReviewSettings.get().command)
    if (command.isEmpty()) throw IOException("Say how to run ReviewLoop in the settings.")
    val line =
        GeneralCommandLine(command + listOf("daemon", "start"))
            // The PATH of a login shell, because an IDE that was started by a click has a short one.
            .withParentEnvironmentType(GeneralCommandLine.ParentEnvironmentType.CONSOLE)
            .withWorkDirectory(PathManager.getHomePath())
    val output =
        try {
            CapturingProcessHandler(line).runProcess(START_MS)
        } catch (error: com.intellij.execution.ExecutionException) {
            throw IOException("${command.first()} was not found. Say how to run it in the settings.", error)
        }
    if (output.isTimeout) throw IOException("ReviewLoop did not start in time.")
    if (output.exitCode != 0) throw IOException(output.stderr.trim().ifEmpty { "ReviewLoop did not start." })
}
