package dev.reviewloop

import com.intellij.openapi.project.Project
import com.intellij.openapi.ui.DialogWrapper
import com.intellij.openapi.ui.ValidationInfo
import com.intellij.ui.components.JBLabel
import com.intellij.ui.components.JBRadioButton
import com.intellij.ui.components.JBScrollPane
import com.intellij.ui.components.JBTextArea
import com.intellij.util.ui.JBFont
import com.intellij.util.ui.JBUI
import java.awt.BorderLayout
import java.awt.Component
import java.awt.KeyboardFocusManager.BACKWARD_TRAVERSAL_KEYS
import java.awt.KeyboardFocusManager.FORWARD_TRAVERSAL_KEYS
import java.awt.event.ActionEvent
import javax.swing.Action
import javax.swing.BoxLayout
import javax.swing.ButtonGroup
import javax.swing.JComponent
import javax.swing.JPanel

class Option(val id: String, val label: String, val isRecommended: Boolean = false)

/** What to ask, with everything that comes from others in it. */
class Ask(
    val title: String,
    val text: String,
    val yes: String,
    val no: String? = null,
    val options: List<Option> = emptyList(),
    /** Label of a field for free text. Null if there is none. */
    val field: String? = null,
    val initial: String = "",
    /** What is wrong, or null. */
    val check: (option: String?, text: String) -> String? = { _, _ -> null },
)

class Reply(val isYes: Boolean, val option: String?, val text: String)

/** One dialog for every question. The text is in a text area, which never reads it as HTML. */
class AskDialog(project: Project?, private val ask: Ask) : DialogWrapper(project) {
    private val buttons = ask.options.map { option ->
        val hint = if (option.isRecommended) " (recommended)" else ""
        option to JBRadioButton(plain(option.label) + hint, false)
    }
    private val field = JBTextArea(ask.initial, if (ask.initial.isEmpty()) 3 else 1, 60)
    var reply: Reply? = null
        private set

    init {
        title = ask.title
        setOKButtonText(ask.yes)
        ButtonGroup().apply { buttons.forEach { add(it.second) } }
        init()
    }

    private val chosen: String?
        get() = buttons.find { it.second.isSelected }?.first?.id

    override fun createCenterPanel(): JComponent {
        val text =
            JBTextArea(ask.text).apply {
                isEditable = false
                lineWrap = true
                wrapStyleWord = true
                rows = minOf(16, ask.text.length / 70 + ask.text.count { it == '\n' } + 1)
                columns = 70
                isOpaque = false
                font = JBFont.label()
                caretPosition = 0
            }
        val inputs = JPanel().apply { layout = BoxLayout(this, BoxLayout.Y_AXIS) }
        buttons.forEach { inputs.add(it.second) }
        return JPanel(BorderLayout(0, JBUI.scale(12))).apply {
            add(JBScrollPane(text).apply { border = JBUI.Borders.empty() }, BorderLayout.CENTER)
            if (ask.field != null) {
                field.lineWrap = true
                field.font = JBFont.label()
                // Tab goes to the next control, as in every dialog.
                for (keys in listOf(FORWARD_TRAVERSAL_KEYS, BACKWARD_TRAVERSAL_KEYS)) {
                    field.setFocusTraversalKeys(keys, null)
                }
                inputs.add(JBLabel(ask.field).apply { labelFor = field })
                inputs.add(JBScrollPane(field))
            }
            inputs.components.forEach { (it as JComponent).alignmentX = Component.LEFT_ALIGNMENT }
            if (inputs.componentCount > 0) add(inputs, BorderLayout.SOUTH)
        }
    }

    override fun getPreferredFocusedComponent(): JComponent? =
        buttons.firstOrNull()?.second ?: field.takeIf { ask.field != null }

    override fun doValidate(): ValidationInfo? =
        ask.check(chosen, field.text.trim())?.let { ValidationInfo(it, field) }

    override fun createActions(): Array<Action> {
        val no = ask.no ?: return arrayOf(okAction, cancelAction)
        val refuse =
            object : DialogWrapperAction(no) {
                override fun doAction(event: ActionEvent) {
                    reply = Reply(false, chosen, field.text.trim())
                    close(NEXT_USER_EXIT_CODE)
                }
            }
        return arrayOf(okAction, refuse, cancelAction)
    }

    override fun doOKAction() {
        reply = Reply(true, chosen, field.text.trim())
        super.doOKAction()
    }
}

/** Asks on the UI thread and returns what the user said. Null if they closed the dialog. */
fun askUser(project: Project?, ask: Ask): Reply? = AskDialog(project, ask).run {
    show()
    reply
}
