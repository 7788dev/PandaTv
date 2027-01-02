package app.panda.tv.ui

import app.panda.tv.model.UserState
import app.panda.tv.state.UserStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

internal class LibrarySubscription(
    private val store: UserStore,
    private val scope: CoroutineScope,
    private val render: (previous: UserState?, current: UserState) -> Unit,
) {
    private var unsubscribe: (() -> Unit)? = null

    fun show() {
        if (unsubscribe != null) return
        var visible = true
        var displayed: UserState? = null
        fun refresh() {
            if (!visible) return
            val current = store.get()
            val previous = displayed
            if (current === previous) return
            displayed = current
            render(previous, current)
        }
        val removeListener = store.subscribe { scope.launch { refresh() } }
        unsubscribe = {
            visible = false
            removeListener()
        }
        refresh()
    }

    fun hide() {
        unsubscribe?.invoke()
        unsubscribe = null
    }
}
