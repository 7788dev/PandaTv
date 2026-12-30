package app.panda.tv.ui

import app.panda.tv.model.Quality
import app.panda.tv.model.Settings
import app.panda.tv.model.StateAction

object PlaybackPreferences {
    var quality: Quality? = null
    var speed: Double? = null
    private var defaultSpeed: Double? = null

    fun observeDefaults(settings: Settings) {
        if (defaultSpeed != null && defaultSpeed != settings.speed) speed = null
        defaultSpeed = settings.speed
    }

    fun defaultsSaved(action: StateAction.UpdateSettings) {
        action.speed?.let { speed = null; defaultSpeed = it }
    }
}
