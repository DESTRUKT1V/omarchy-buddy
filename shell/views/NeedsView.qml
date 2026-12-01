import QtQuick
import "../theme"
import "../components"

// An agent session waits for a decision (a permission, a question with
// options, a plan): the pop-up stays until answered and shows one request at
// a time (AskCard: several page and slide, subagents ask in parallel).
// O-Morchy sits in the card's head only, so a long request uses the full
// width below him.
Column {
  id: view
  required property var app
  property bool shown: false
  // Height the island leaves for this view (window minus a gap above and below).
  property real maxHeight: Theme.s(600)
  visible: opacity > 0
  opacity: shown ? 1 : 0
  scale: shown || Theme.reduceMotion ? 1 : 0.97
  Behavior on opacity { SequentialAnimation { PauseAnimation { duration: view.shown ? 140 : 0 } NumberAnimation { duration: view.shown ? 260 : 140; easing.type: Easing.OutCubic } } }
  Behavior on scale { NumberAnimation { duration: 280; easing.type: Easing.OutCubic } }
  width: Theme.s(440) + 17 * Theme.morchyPx(4) + Theme.s(14)

  AskCard { app: view.app; width: parent.width; maxHeight: view.maxHeight }
}
