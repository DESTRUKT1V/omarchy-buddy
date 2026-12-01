import QtQuick
import qs.Commons
import "../theme"
import "../SessionLogic.js" as SessionLogic

// One request at a time (#398), the same card in the pop-up (NeedsView) and
// in the open view's "Für dich": which request of how many ("Rückfrage 2 von
// 3", a chip per request; only when more than one waits or waited), who asks
// and why (agent, main session or subagent, the task, its last step), what is
// asked, the countdown and the answers. Which one shows is one state for both
// (Sessions.askKey). After an answer the card says so for a moment ("Erlaubt"),
// slides out to the left and the next one comes in from the right; paging
// (arrows, chips, a sideways swipe on the touchpad) slides the way it goes.
// The answer itself is on its way at the click; the card only shows it. All
// of it is time-based; with "Weniger Bewegung" the cards only cross-fade.
// Only what is asked scrolls.
Column {
  id: card
  required property var app
  property bool face: true            // O-Morchy beside the name (the pop-up)
  property string keys: ""            // focus keys in the open view's list (RequestButtons)
  property real maxHeight: 100000     // the room the pop-up leaves for the card
  readonly property var sessions: app.sessions
  // What the card shows: the ask it holds while it confirms and slides out,
  // else the current one.
  property var shownAsk: null
  readonly property var ask: shownAsk || ({ key: "", session: { name: "", requests: [] }, request: null })
  readonly property string askKey: ask.key
  onAskKeyChanged: bodyFlick.contentY = 0
  property string stamp: ""           // "Erlaubt": the answer just given
  property int dir: 1                 // +1: out to the left, the next one from the right
  readonly property bool askBusy: stamp !== "" || slide.running  // (Probe: tests wait for it)
  spacing: Theme.s(8)

  function sync() {
    if (stamp !== "" || slide.running) return
    var live = sessions.currentAsk
    if (!live || !shownAsk || live.key === shownAsk.key || !visible) { shownAsk = live; return }
    // Still waiting: the user paged. Gone (answered elsewhere, run out): on to the next.
    var from = shownAsk.key
    dir = sessions.asks.some(function(a) { return a.key === from }) ? sessions.askDir : 1
    slide.restart()
  }
  function leave() {
    var live = sessions.currentAsk
    if (visible && live && shownAsk && live.key !== shownAsk.key) { dir = 1; slide.restart() }
    else { stamp = ""; shownAsk = live }
  }
  Component.onCompleted: sync()
  onVisibleChanged: sync()
  Connections {
    target: card.sessions
    function onCurrentAskChanged() { card.sync() }
    function onAnswered(key, what) {
      if (!card.visible || !card.shownAsk || card.shownAsk.key !== key) return
      card.stamp = Theme.t(what)
      confirm.restart()
      stampText.Accessible.announce(card.stamp)
    }
  }
  Timer { id: confirm; interval: 500; onTriggered: card.leave() }
  SequentialAnimation {
    id: slide
    readonly property real travel: Theme.reduceMotion ? 0 : card.width
    ParallelAnimation {
      NumberAnimation { target: shift; property: "x"; to: -card.dir * slide.travel; duration: 140; easing.type: Easing.InCubic }
      NumberAnimation { target: stageBox; property: "opacity"; to: 0; duration: 140 }
    }
    ScriptAction { script: { card.stamp = ""; card.shownAsk = card.sessions.currentAsk; shift.x = card.dir * slide.travel } }
    ParallelAnimation {
      NumberAnimation { target: shift; property: "x"; to: 0; duration: 240; easing.type: Easing.OutCubic }
      NumberAnimation { target: stageBox; property: "opacity"; to: 1; duration: 240; easing.type: Easing.OutCubic }
    }
    onFinished: card.sync()
  }
  // A sideways swipe pages (SessionLogic.swipe); up and down stays the question's.
  property var swipeState: ({ acc: 0, at: 0, rest: 0 })
  function swiped(dx, dy) {  // (also Probe.testSwipe)
    swipeState = SessionLogic.swipe(swipeState, dx, dy, Date.now())
    if (swipeState.step) sessions.pageAsk(swipeState.step)
  }
  WheelHandler {
    blocking: false
    acceptedDevices: PointerDevice.Mouse | PointerDevice.TouchPad
    onWheel: function(event) { card.swiped(event.angleDelta.x, event.angleDelta.y) }
  }

  Column {
    id: top
    readonly property string probeOwner: "view"  // only pages (Probe.ownerOf)
    visible: card.sessions.askHeader !== ""
    width: parent.width
    spacing: Theme.s(6)
    Item {
      width: parent.width
      height: Math.max(count.implicitHeight, pager.height)
      Label {
        id: count
        anchors.verticalCenter: parent.verticalCenter
        text: card.sessions.askHeader
        color: Theme.urgent
        font.weight: Font.DemiBold
        font.features: { "tnum": 1 }
        Accessible.role: Accessible.Heading
        Accessible.name: text
      }
      Pager { id: pager; app: card.app; anchors.right: parent.right; anchors.verticalCenter: parent.verticalCenter }
    }
    // One chip per request of the stack, never more than fit in one line.
    Row {
      id: chipRow
      readonly property var row: SessionLogic.chips(card.sessions.stack, card.sessions.askKey, 5)
      function text(chip) { return SessionLogic.agentMark(chip.agent) + "  " + chip.label }
      // (the shown chip's bold text is a little wider than measured)
      readonly property var widths: SessionLogic.chipWidths(row.chips.map(function(c) { return Math.ceil(chipFont.advanceWidth(text(c))) + Theme.s(22) }),
        width - spacing * (row.chips.length - 1) - (before.visible ? before.width + spacing : 0) - (after.visible ? after.width + spacing : 0))
      FontMetrics { id: chipFont; font.family: Theme.fontFamily; font.pixelSize: Theme.fCaption }
      width: parent.width
      spacing: Theme.s(6)
      Link {
        id: before
        visible: chipRow.row.before > 0
        enabled: chipRow.row.beforeKey !== ""
        anchors.verticalCenter: parent.verticalCenter
        text: Theme.t("ask.more", chipRow.row.before)
        name: Theme.t("a11y.more", chipRow.row.before)
        onActivated: card.sessions.showAsk(chipRow.row.beforeKey)
      }
      Repeater {
        model: chipRow.row.chips
        Rectangle {
          id: chip
          required property var modelData
          required property int index
          readonly property string label: modelData.label  // (Probe.nameOf)
          width: chipRow.widths[index] || 0
          height: chipText.implicitHeight + Theme.s(9)
          radius: Theme.radius
          color: modelData.current ? Util.alpha(Theme.urgent, 0.14) : "transparent"
          border.width: 1
          border.color: modelData.current ? Theme.urgent : Util.alpha(Theme.fg, 0.22)
          opacity: modelData.done ? 0.55 : 1
          Label {
            id: chipText
            anchors.centerIn: parent
            width: Math.min(implicitWidth, chip.width - Theme.s(16))
            text: chipRow.text(chip.modelData)
            elide: Text.ElideMiddle
            font.pixelSize: Theme.fCaption
            font.strikeout: chip.modelData.done
            font.weight: chip.modelData.current ? Font.DemiBold : Font.Normal
            color: chip.modelData.current ? Theme.fg : Theme.muted
          }
          Click {
            anchors.fill: parent
            anchors.margins: -Theme.s(3)
            enabled: !chip.modelData.done
            ringRadius: Theme.ring(chip.radius)
            name: SessionLogic.chipName(chip.modelData, Theme.lang)
            onActivated: card.sessions.showAsk(chip.modelData.key)
          }
        }
      }
      Link {
        id: after
        visible: chipRow.row.after > 0
        enabled: chipRow.row.afterKey !== ""
        anchors.verticalCenter: parent.verticalCenter
        text: Theme.t("ask.more", chipRow.row.after)
        name: Theme.t("a11y.more", chipRow.row.after)
        onActivated: card.sessions.showAsk(chipRow.row.afterKey)
      }
    }
  }

  Item {
    id: stageBox
    width: parent.width
    height: stage.implicitHeight
    transform: Translate { id: shift }

    Column {
      id: stage
      width: parent.width
      spacing: Theme.s(7)
      // The card on its way out answers nothing any more.
      enabled: !card.askBusy

      Item {
        id: head
        width: parent.width
        height: Math.max(morchy.height, who.implicitHeight)
        Loader {
          id: morchy
          active: card.face
          sourceComponent: OMorchy { paused: card.app.paused; px: Theme.morchyPx(4); mood: "needs"; emote: card.app.emote }
        }
        Column {
          id: who
          x: card.face ? morchy.width + Theme.s(14) : 0
          width: parent.width - x
          anchors.verticalCenter: parent.verticalCenter
          spacing: Theme.s(3)
          Row {
            spacing: Theme.s(8)
            // The asking agent's logo before the session's name.
            Label {
              id: needsMark
              anchors.baseline: needsName.baseline
              text: SessionLogic.agentMark(card.ask.session.agent)
              font.pixelSize: Theme.fTitle
              color: Theme.urgent
              Accessible.ignored: true  // the line below names the agent
            }
            Label {
              id: needsName
              width: Math.min(implicitWidth, who.width - needsMark.implicitWidth - needsState.implicitWidth - Theme.s(16))
              text: card.ask.session.name
              font.weight: Font.DemiBold
              font.pixelSize: Theme.fTitle
              elide: Text.ElideMiddle
            }
            Label {
              id: needsState
              anchors.baseline: needsName.baseline
              text: SessionLogic.askLabel(card.ask, Theme.lang)
              color: Theme.urgent
              font.weight: Font.Medium
            }
          }
          // Who asks, since when and how full its context is: too long, the name is cut.
          Row {
            id: whoLine
            readonly property var line: SessionLogic.askWho(card.ask, card.app.now, Theme.lang, card.sessions.usage)
            visible: !!card.shownAsk
            Label {
              width: Math.min(implicitWidth, who.width - whoSince.implicitWidth - whoContext.implicitWidth)
              text: whoLine.line.who
              color: Theme.muted
              font.pixelSize: Theme.fCaption
              elide: Text.ElideRight
            }
            Label { id: whoSince; text: whoLine.line.since; color: Theme.muted; font.pixelSize: Theme.fCaption; font.features: { "tnum": 1 } }
            Label { id: whoContext; text: whoLine.line.context; color: whoLine.line.warn ? Theme.fg : Theme.muted
                    font.pixelSize: Theme.fCaption; font.features: { "tnum": 1 } }
          }
          // The task and the last step: a line each, none without its fact.
          Repeater {
            model: !card.shownAsk ? [] : [SessionLogic.askTask(card.ask, Theme.lang), SessionLogic.askLast(card.ask, Theme.lang)]
            Label {
              required property string modelData
              visible: text !== ""
              width: who.width
              text: modelData
              color: Theme.muted
              font.pixelSize: Theme.fCaption
              font.features: { "tnum": 1 }
              elide: Text.ElideRight
            }
          }
        }
      }
      Flickable {
        id: bodyFlick
        width: parent.width
        height: Math.min(body.implicitHeight, Math.max(Theme.s(80), card.maxHeight - (top.visible ? top.height + card.spacing : 0)
          - head.height - countdown.height - buttons.height - stage.spacing * 3))
        contentHeight: body.implicitHeight
        interactive: contentHeight > height
        boundsBehavior: Flickable.StopAtBounds
        clip: true
        AskBody { id: body; app: card.app; width: parent.width; ask: card.ask; lines: 2; keys: card.keys }
      }
      ScrollFade { flick: bodyFlick }
      Countdown { id: countdown; app: card.app; width: parent.width; ask: card.ask }
      RequestButtons { id: buttons; app: card.app; width: parent.width; session: card.ask.session; request: card.ask.request
                       keys: card.keys; topPadding: Theme.s(2) }
    }

    // The answer just given, over the card until it slides out.
    Rectangle {
      anchors.fill: parent
      anchors.margins: -Theme.s(4)
      radius: Theme.radius
      color: Util.alpha(Theme.bg, 0.92)
      visible: opacity > 0
      opacity: card.stamp !== "" ? 1 : 0
      Behavior on opacity { enabled: card.stamp !== ""; NumberAnimation { duration: 120 } }
      Label {
        id: stampText
        anchors.centerIn: parent
        text: "󰄬  " + card.stamp
        color: Theme.good
        font.pixelSize: Theme.fTitle
        font.weight: Font.DemiBold
        Accessible.role: Accessible.AlertMessage
        Accessible.name: card.stamp
      }
    }
  }
}
