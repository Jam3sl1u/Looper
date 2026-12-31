package dev.reviewloop

import com.intellij.icons.AllIcons
import com.intellij.openapi.actionSystem.ActionManager
import com.intellij.openapi.actionSystem.ActionUpdateThread
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.actionSystem.DefaultActionGroup
import com.intellij.openapi.project.DumbAware
import com.intellij.openapi.project.DumbAwareAction
import com.intellij.openapi.project.Project
import com.intellij.openapi.ui.SimpleToolWindowPanel
import com.intellij.openapi.wm.ToolWindow
import com.intellij.openapi.wm.ToolWindowFactory
import com.intellij.ui.ColoredTreeCellRenderer
import com.intellij.ui.DoubleClickListener
import com.intellij.ui.PopupHandler
import com.intellij.ui.SimpleTextAttributes
import com.intellij.ui.components.JBScrollPane
import com.intellij.ui.content.ContentFactory
import com.intellij.ui.treeStructure.Tree
import com.intellij.util.ui.tree.TreeUtil
import java.awt.event.KeyAdapter
import java.awt.event.KeyEvent
import java.awt.event.MouseEvent
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import javax.swing.Icon
import javax.swing.JTree
import javax.swing.tree.DefaultMutableTreeNode
import javax.swing.tree.DefaultTreeModel

class ReviewToolWindowFactory : ToolWindowFactory, DumbAware {
    override fun createToolWindowContent(project: Project, toolWindow: ToolWindow) {
        val panel = ReviewPanel(project)
        val content = ContentFactory.getInstance().createContent(panel, null, false)
        toolWindow.contentManager.addContent(content)
        Reviews.get().listen(content) { Reviews.background { panel.load() } }
        Reviews.background { panel.load() }
    }
}

/** What stands behind a node of the tree. */
class Node(val job: Job, val entry: Entry) {
    override fun toString(): String = entry.label
}

class ReviewPanel(project: Project) : SimpleToolWindowPanel(true, true) {
    private val actions = Actions(project)
    private val root = DefaultMutableTreeNode()
    private val model = DefaultTreeModel(root)
    val tree = Tree(model)
    /** Jobs with everything in them, by ID. Asked for again when something happened. */
    private val loaded = ConcurrentHashMap<String, Pair<Job, List<Entry>>>()

    init {
        tree.isRootVisible = false
        tree.showsRootHandles = true
        tree.cellRenderer = EntryRenderer()
        tree.accessibleContext.accessibleName = "Reviews"
        object : DoubleClickListener() {
                override fun onDoubleClick(event: MouseEvent): Boolean = open()
            }
            .installOn(tree)
        tree.addKeyListener(
            object : KeyAdapter() {
                override fun keyPressed(event: KeyEvent) {
                    if (event.keyCode == KeyEvent.VK_ENTER && open()) event.consume()
                }
            }
        )
        val group = createActions()
        val toolbar = ActionManager.getInstance().createActionToolbar("ReviewLoop", group, true)
        toolbar.targetComponent = tree
        setToolbar(toolbar.component)
        PopupHandler.installPopupMenu(tree, group, "ReviewLoop")
        setContent(JBScrollPane(tree))
        show(null)
    }

    private val selected: Node?
        get() = (tree.lastSelectedPathComponent as? DefaultMutableTreeNode)?.userObject as? Node

    private fun open(): Boolean {
        val node = selected ?: return false
        actions.open(node.job, node.entry.target ?: return false)
        return true
    }

    /** Loads what changed and shows it. Waits for the daemon. */
    @Synchronized
    fun load() {
        val reviews = Reviews.get()
        val jobs = reviews.jobs
        for (job in jobs.orEmpty()) {
            if ((loaded[job.id]?.first?.lastSeq ?: -1) >= job.lastSeq) continue
            try {
                val full = reviews.api.job(job.id)
                val changes = if (full.resultCommit == null) null else reviews.api.changes(job.id)
                loaded[job.id] = full to partsOf(full, changes)
            } catch (_: IOException) {
                // Shown without its parts until the next event.
            }
        }
        Reviews.onUi { show(jobs) }
    }

    fun show(jobs: List<Job>?) {
        tree.emptyText.text = if (jobs == null) "ReviewLoop is not running." else "No reviews yet."
        val hint = if (jobs == null) "Start it" else "Review this branch"
        tree.emptyText.appendSecondaryText(hint, SimpleTextAttributes.LINK_ATTRIBUTES) {
            if (Reviews.get().jobs == null) actions.connect() else actions.start()
        }
        val open = TreeUtil.collectExpandedPaths(tree).mapNotNull { keyOf(it.lastPathComponent) }.toSet()
        val current = selected?.let { it.job.id to it.entry.key }
        root.removeAllChildren()
        for (job in jobs.orEmpty()) {
            val (full, parts) = loaded[job.id] ?: (job to emptyList())
            root.add(nodeOf(full, Entry(job.id, titleOf(full), describe(full), children = parts)))
        }
        model.reload()
        for (node in TreeUtil.treeNodeTraverser(root)) {
            val path = TreeUtil.getPathFromRoot(node as DefaultMutableTreeNode)
            if (keyOf(node) in open) tree.expandPath(path)
            if (current != null && keyOf(node) == current) tree.selectionPath = path
        }
    }

    private fun keyOf(node: Any?): Pair<String, String>? =
        ((node as? DefaultMutableTreeNode)?.userObject as? Node)?.let { it.job.id to it.entry.key }

    private fun nodeOf(job: Job, entry: Entry): DefaultMutableTreeNode =
        DefaultMutableTreeNode(Node(job, entry)).apply {
            entry.children.forEach { add(nodeOf(job, it)) }
        }

    private fun createActions() =
        DefaultActionGroup().apply {
            add(Command("Review This Branch", AllIcons.General.Add, { true }) { actions.start() })
            addSeparator()
            add(ForJob("Continue", AllIcons.Actions.Resume, Job::canResume) { actions.resume(it.id) })
            add(ForJob("Pause", AllIcons.Actions.Pause, Job::isWorking, actions::pause))
            add(ForJob("Apply to Your Branch…", AllIcons.Vcs.Merge, Job::isReady, actions::apply))
            add(
                Command("Go to Code", AllIcons.Actions.EditSource, { findingOf(selected)?.file != null }) {
                    val node = selected
                    findingOf(node)?.let { actions.goToCode(node!!.job.id, it) }
                }
            )
            addSeparator()
            add(
                ForJob("Close Without Applying", AllIcons.Actions.Checked, Job::isReady, actions::accept)
            )
            add(
                ForJob("Cancel", AllIcons.Actions.Cancel, { it.finishedAt == null }, actions::cancel)
            )
            add(
                ForJob("Remove Files and Branch", AllIcons.Actions.GC, { it.finishedAt != null }) {
                    actions.discard(it)
                }
            )
        }

    private fun findingOf(node: Node?): Finding? =
        (node?.entry?.target as? Target.ToFinding)?.finding

    private open inner class Command(
        text: String,
        icon: Icon,
        private val fits: () -> Boolean,
        private val act: () -> Unit,
    ) : DumbAwareAction(text, null, icon) {
        // Asks the tree what is selected.
        override fun getActionUpdateThread() = ActionUpdateThread.EDT

        override fun update(event: AnActionEvent) {
            event.presentation.isEnabled = fits()
        }

        override fun actionPerformed(event: AnActionEvent) = act()
    }

    private inner class ForJob(
        text: String,
        icon: Icon,
        fits: (Job) -> Boolean,
        act: (Job) -> Unit,
    ) : Command(text, icon, { selected?.job?.let(fits) == true }, { selected?.job?.let(act) })
}

private class EntryRenderer : ColoredTreeCellRenderer() {
    override fun customizeCellRenderer(
        tree: JTree,
        value: Any?,
        selected: Boolean,
        expanded: Boolean,
        leaf: Boolean,
        row: Int,
        hasFocus: Boolean,
    ) {
        val node = (value as? DefaultMutableTreeNode)?.userObject as? Node ?: return
        val (job, entry) = node.job to node.entry
        icon =
            when (entry.target) {
                null -> if (entry.key == job.id) iconOf(job) else null
                is Target.ToQuestion -> AllIcons.General.QuestionDialog
                is Target.ToApproval -> AllIcons.General.Warning
                is Target.ToFinding -> AllIcons.General.InspectionsEye
                is Target.ToLog -> AllIcons.Nodes.Console
                is Target.ToDiff -> AllIcons.Actions.Diff
            }
        append(plain(entry.label))
        append("  ${plain(entry.description)}", SimpleTextAttributes.GRAYED_ATTRIBUTES)
    }

    private fun iconOf(job: Job): Icon =
        when {
            job.isWorking -> AllIcons.Process.Step_passive
            job.isReady || job.state == "COMPLETED" -> AllIcons.General.InspectionsOK
            job.state == "FAILED" -> AllIcons.General.Error
            job.finishedAt != null -> AllIcons.Actions.Cancel
            job.state == "PAUSED" -> AllIcons.Actions.Pause
            else -> AllIcons.General.Warning
        }
}
