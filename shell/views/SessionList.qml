import QtQuick
import qs.Commons
import "../theme"
import "../components"
import "../SessionLogic.js" as SessionLogic
import "../PrLogic.js" as PrLogic

// The open view's section of agent sessions (Claude, Codex). In "Für
// dich" the waiting ones are the pop-up's card alone (AskCard, #398): one
// request at a time, its chips say who else waits, its buttons lead to the
// window (#399). The others are rows by project (#403, SessionLogic.overview):
// the working ones marked, with task, step, tool and subagents, the resting
// ones one grey line. A click unfolds a row's last steps, its arrow goes to
// the terminal, "×" hides it until its next hook event. A long list folds the
// resting ones from the 8th row on.
Column {
  id: view
  required property var app
  // The "Für dich" block's part (the waiting sessions' card, no title) or the
  // list below it (the others, SessionLogic.forYouPart).
  property bool forYou: false
  property bool gap: false  // something above the title
  // Until the first session came (#192): how one comes, and the agents found.
  readonly property bool empty: !forYou && !view.app.prefs.agentsSeen && view.app.sessions.sessions.length === 0
  readonly property bool lookAround: empty && view.app.mode === "open"
  onLookAroundChanged: if (lookAround) view.app.settings.checkAgents()
  visible: forYou ? view.app.sessions.needsCount > 0 : view.empty || view.app.sessions.shownCount > view.app.sessions.needsCount
  spacing: Theme.s(8)
  // Closed, the cards keep what they last showed instead of being rebuilt
  // with every hook event; opening brings them up to date.
  property var rows: []
  Binding on rows { when: view.app.mode === "open"; value: view.app.sessions.sessions; restoreMode: Binding.RestoreNone }
  // The list by project (SessionLogic.overview, #403). Its rows are rebuilt
  // with a hook event or when one moves (starts, stops, folds), not with every tick of `now`.
  readonly property var live: SessionLogic.overview(forYou ? [] : rows, view.app.now, view.app.sessions.hidden, view.app.sessions.unfolded, Theme.lang, view.app.sessions.prs)
  readonly property string shape: SessionLogic.overviewShape(live)
  property var items: []
  function pick() { items = live ? live.items : [] }
  onRowsChanged: pick()
  onShapeChanged: pick()
  // The working agents' marks breathe together, slowly, by time (the rows
  // are rebuilt with every hook event; the beat is not): not with "Weniger
  // Bewegung", not while the island is closed or paused.
  property real pulse: 1
  SequentialAnimation on pulse {
    running: !view.forYou && view.app.mode === "open" && view.live.working > 0 && !Theme.reduceMotion && !view.app.paused
    loops: Animation.Infinite
    NumberAnimation { to: 0.35; duration: 1100; easing.type: Easing.InOutSine }
    NumberAnimation { to: 1; duration: 1100; easing.type: Easing.InOutSine }
    onRunningChanged: if (!running) view.pulse = 1
  }

  // Omarchy's default agent; a click opens Omarchy's own choice (#131).
  SectionTitle {
    visible: !view.forYou
    topPadding: view.gap ? Theme.s(6) : 0
    text: Theme.t("sessions.title")
    note: view.live.summary
    link: view.app.sessions.defaultAgent ? Theme.t("sessions.default", view.app.sessions.defaultAgent) : ""
    linkName: Theme.t("a11y.defaultAgent", view.app.sessions.defaultAgent)
    onLinkClicked: view.app.sessions.pickDefaultAgent()
  }
  Column {
    visible: view.empty
    x: Theme.s(4)
    width: view.width - Theme.s(8)
    spacing: Theme.s(6)
    Label {
      width: parent.width
      text: Theme.t("sessions.empty")
      wrapMode: Text.WordWrap
    }
    Flow {
      id: foundFlow
      readonly property var found: SessionLogic.foundAgents(view.app.settings.agentsInstalled)
      visible: found.length > 0
      width: parent.width
      spacing: Theme.s(12)
      Label { text: Theme.t("sessions.found"); color: Theme.muted; font.pixelSize: Theme.fCaption }
      Repeater {
        model: foundFlow.found
        Label {
          required property var modelData
          text: modelData.mark + "  " + modelData.name
          color: Theme.muted
          font.pixelSize: Theme.fCaption
        }
      }
    }
  }
  Rectangle {
    visible: view.forYou && view.app.sessions.asks.length > 0
    width: view.width
    height: askCard.implicitHeight + Theme.s(22)
    radius: Theme.radius
    color: Util.alpha(Theme.urgent, 0.12)
    border.width: 1
    border.color: Util.alpha(Theme.urgent, 0.3)
    clip: true  // the card slides out inside it
    Loader {
      id: askCard
      active: view.forYou
      x: Theme.s(14)
      y: Theme.s(11)
      width: parent.width - Theme.s(28)
      sourceComponent: AskCard { app: view.app; face: false; keys: "list" }
    }
  }
  Repeater {
    model: view.items

    Loader {
      required property var modelData
      width: view.width
      sourceComponent: modelData.kind === "project" ? projectHead : sessionRow
    }
  }

  // A project with several sessions: its name, small beside it how many agents and how many work.
  Component {
    id: projectHead
    Item {
      height: projectName.implicitHeight + Theme.s(4)
      Accessible.role: Accessible.Heading
      Accessible.name: Theme.t("a11y.project", modelData.name, modelData.note)
      Label {
        id: projectName
        x: Theme.s(4)
        y: Theme.s(4)
        width: Math.min(implicitWidth, parent.width - projectNote.implicitWidth - Theme.s(16))
        text: modelData.name
        font.weight: Font.DemiBold
        elide: Text.ElideMiddle
      }
      Label {
        id: projectNote
        anchors { left: projectName.right; leftMargin: Theme.s(8); baseline: projectName.baseline }
        text: modelData.note
        color: Theme.muted
        font.pixelSize: Theme.fCaption
        font.features: { "tnum": 1 }
      }
    }
  }

  // One session. Working: marked, with its task, step, tool and subagents;
  // resting: one grey line. A click unfolds its last steps.
  Component {
    id: sessionRow
    Item {
      id: slot
      readonly property var session: modelData.session  // (tests/live acts on it by this, Probe.ownerOf)
      height: row.height

      Rectangle {
        id: row
        readonly property var session: slot.session
        readonly property string name: modelData.name  // tests/live clicks the row by its name
        readonly property bool working: modelData.working
        readonly property bool open: view.app.sessions.openRows[session.id] === true
        readonly property bool behind: view.app.sessions.background(session)
        readonly property bool ending: view.app.sessions.endingKey === session.id
        readonly property bool focusable: session.window !== "" || session.orca
        readonly property var rest: SessionLogic.restText(session, view.app.now, Theme.lang)
        readonly property string stateLine: working ? SessionLogic.worksText(session, view.app.now, Theme.lang) : rest.text
        readonly property var context: SessionLogic.contextNote(view.app.sessions.usage, session, Theme.lang)
        // Its branch's pull request (#550): red checks on a resting row mark it like an error.
        readonly property var pr: PrLogic.find(view.app.sessions.prs, session)
        readonly property var prNote: PrLogic.note(pr, Theme.lang)
        readonly property bool alarm: !working && (rest.error || PrLogic.needsYou(pr))
        x: modelData.child ? Theme.s(16) : 0
        width: slot.width - x
        height: rowContent.implicitHeight + Theme.s(working ? 18 : 12)
        radius: Theme.radius
        color: working ? Util.alpha(Theme.accent, rowMouse.containsMouse ? 0.17 : 0.11)
          : rowMouse.containsMouse ? Util.alpha(Theme.fg, 0.08) : "transparent"

        // Under the content: its buttons keep their own clicks.
        Click {
          id: rowMouse
          anchors.fill: parent
          ringRadius: row.radius
          name: SessionLogic.rowLabel(modelData, row.stateLine, row.open, Theme.lang)
          key: "session|" + row.session.id
          onActivated: view.app.sessions.toggleRow(row.session.id)
        }

        // The state's mark in a gutter left of the name: it breathes while the agent works.
        Item {
          x: Theme.s(10)
          y: rowContent.y + rowHead.y
          width: Theme.s(14)
          height: rowHead.height
          Rectangle {
            anchors.centerIn: parent
            width: Theme.s(8); height: width; radius: width / 2
            color: row.alarm ? Theme.urgent : row.working ? Theme.accent : Theme.muted
            opacity: row.working ? view.pulse : 1
          }
        }

        Column {
          id: rowContent
          anchors { left: parent.left; right: parent.right; verticalCenter: parent.verticalCenter; leftMargin: Theme.s(32); rightMargin: Theme.s(12) }
          spacing: Theme.s(4)

          // Name, small beside it who and where (working) or the task (resting); right the state and the row's buttons.
          Item {
            id: rowHead
            readonly property real room: width - rowRight.width - Theme.s(10)
            width: parent.width
            height: rowName.implicitHeight
            Label {
              id: rowName
              width: Math.min(implicitWidth, Math.max(Theme.s(60), rowHead.room - Math.min(rowBeside.implicitWidth, rowHead.room * (row.working ? 0.4 : 0.55)) - Theme.s(8)))
              text: modelData.name
              color: row.working ? Theme.fg : Theme.muted
              font.weight: row.working ? Font.DemiBold : Font.Medium
              elide: Text.ElideMiddle
            }
            Label {
              id: rowBeside
              anchors { left: rowName.right; leftMargin: Theme.s(8); baseline: rowName.baseline }
              width: Math.max(0, rowHead.room - rowName.width - Theme.s(8))
              visible: width > Theme.s(20)
              text: (row.working ? modelData.role : SessionLogic.restDetail(row.session, view.app.now, Theme.lang))
                + (row.behind ? (row.working ? " · " : "  ") + Theme.t("sessions.background") : "")
              color: Theme.muted
              font.pixelSize: Theme.fCaption
              elide: Text.ElideRight
            }
            Row {
              id: rowRight
              anchors.right: parent.right
              height: parent.height
              spacing: Theme.s(8)
              Label {
                y: rowName.baselineOffset - baselineOffset
                text: row.stateLine
                color: row.working ? Theme.accentText : row.rest.error ? Theme.urgent : Theme.muted
                font.pixelSize: Theme.fCaption
                font.features: { "tnum": 1 }
              }
              // A resting row says its context only once it is worth a look; a working one beside its first line.
              Label {
                visible: !row.working && row.context.warn
                y: rowName.baselineOffset - baselineOffset
                text: row.context.text
                font.pixelSize: Theme.fCaption
                font.features: { "tnum": 1 }
              }
              // The pull request, coloured by its checks; a click opens it.
              Link {
                id: prLink
                visible: row.pr !== null
                y: rowName.baselineOffset - baselineOffset
                text: row.prNote.text
                name: Theme.t("a11y.openPr", row.prNote.long)
                key: "pr|" + row.session.id
                color: hovered ? Theme.fg : row.prNote.tone === "fail" ? Theme.urgent : row.prNote.tone === "pass" ? Theme.good
                  : row.prNote.tone === "merged" ? Theme.aside : Theme.muted
                font.features: { "tnum": 1 }
                onActivated: view.app.sessions.openPr(row.pr)
              }
              // What a click on the row did before #403: to the session's terminal.
              Link {
                visible: row.focusable
                anchors.verticalCenter: parent.verticalCenter
                text: "󰏌"
                name: row.session.orca ? Theme.t("btn.toOrca") : Theme.t("btn.toWindow")
                key: "goto|" + row.session.id
                font.pixelSize: Theme.fBody
                reach: Theme.s(6)
                onActivated: view.app.sessions.focusSession(row.session)
              }
              Link {
                anchors.verticalCenter: parent.verticalCenter
                text: "󰅖"
                name: Theme.t("a11y.hide")
                key: "hide|" + row.session.id
                font.pixelSize: Theme.fBody
                reach: Theme.s(6)
                onActivated: view.app.sessions.hide(row.session)
              }
            }
          }
          // A working row's lines, each only when there is something to say; the context beside the first one.
          Item {
            id: rowLines
            readonly property string task: SessionLogic.taskText(row.session, Theme.lang)
            readonly property string step: SessionLogic.stepText(row.session, Theme.lang)
            readonly property int first: task !== "" ? 0 : step !== "" ? 1 : 2
            readonly property real beside: rowContext.visible ? rowContext.implicitWidth + Theme.s(10) : 0
            visible: row.working
            width: parent.width
            height: linesColumn.implicitHeight
            Label {
              id: rowContext
              visible: text !== ""
              anchors.right: parent.right
              text: row.context.text
              color: row.context.warn ? Theme.fg : Theme.muted
              font.pixelSize: Theme.fCaption
              font.features: { "tnum": 1 }
            }
            Column {
              id: linesColumn
              width: parent.width
              spacing: rowContent.spacing
              Label {
                visible: text !== ""
                width: parent.width - (rowLines.first === 0 ? rowLines.beside : 0)
                text: rowLines.task
                font.pixelSize: Theme.fCaption
                elide: Text.ElideRight
              }
              Label {
                visible: text !== ""
                width: parent.width - (rowLines.first === 1 ? rowLines.beside : 0)
                text: rowLines.step
                font.pixelSize: Theme.fCaption
                font.features: { "tnum": 1 }
                elide: Text.ElideRight
              }
              // What it does right now.
              Marquee {
                width: parent.width - (rowLines.first === 2 ? rowLines.beside : 0)
                text: SessionLogic.nowText(row.session, view.app.now, Theme.lang)
                color: Theme.accentText
                paused: view.app.paused
              }
              Label {
                visible: text !== ""
                width: parent.width
                text: SessionLogic.subagentsText(row.session, view.app.now, Theme.lang)
                color: Theme.muted
                font.pixelSize: Theme.fCaption
                elide: Text.ElideRight
              }
            }
          }
          // Unfolded: the last steps, newest first, beside a thin line.
          Item {
            id: rowTrail
            readonly property var lines: row.open ? SessionLogic.trailLines(row.session, Theme.lang) : []
            visible: row.open
            width: parent.width
            height: trailColumn.implicitHeight + Theme.s(4)
            Rectangle { x: Theme.s(2); y: Theme.s(2); width: 1; height: parent.height - Theme.s(2); color: Util.alpha(Theme.fg, 0.25) }
            Column {
              id: trailColumn
              x: Theme.s(12)
              y: Theme.s(2)
              width: parent.width - x
              spacing: Theme.s(3)
              Label {
                visible: rowTrail.lines.length === 0
                text: Theme.t("row.noTrail")
                color: Theme.muted
                font.pixelSize: Theme.fCaption
              }
              Repeater {
                model: rowTrail.lines
                Label {
                  required property string modelData
                  width: trailColumn.width
                  text: modelData
                  color: Theme.muted
                  font.pixelSize: Theme.fCaption
                  elide: Text.ElideRight
                }
              }
            }
          }
          // A forgotten session ends here, after one question.
          ActionButton {
            visible: view.app.sessions.canEnd(row.session) && !row.ending
            label: Theme.t("sessions.end")
            onClicked: { view.app.sessions.endingKey = row.session.id; view.app.touch() }
          }
          Label {
            visible: row.ending
            width: parent.width
            text: SessionLogic.endQuestion(row.session, view.app.now, Theme.lang)
            wrapMode: Text.WordWrap
            font.pixelSize: Theme.fCaption
          }
          Row {
            visible: row.ending
            spacing: Theme.s(6)
            ActionButton { label: Theme.t("sessions.endNow"); strong: true; onClicked: view.app.sessions.endSession(row.session) }
            ActionButton { label: Theme.t("cancel"); onClicked: { view.app.sessions.endingKey = ""; view.app.touch() } }
          }
        }
      }
    }
  }
  ActionButton {
    // (unfolded, "weniger" only stays while there is something to fold again)
    visible: !view.forYou && (view.app.sessions.unfolded
      ? SessionLogic.overview(view.rows, view.app.now, view.app.sessions.hidden, false, Theme.lang, view.app.sessions.prs).folded : view.live.folded) > 0
    x: Theme.s(4)
    label: view.app.sessions.unfolded ? Theme.t("more.less") : Theme.t("sessions.more", view.live.folded)
    onClicked: { view.app.sessions.unfolded = !view.app.sessions.unfolded; view.app.touch() }
  }
}
