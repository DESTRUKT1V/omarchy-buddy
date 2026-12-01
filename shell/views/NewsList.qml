import QtQuick
import qs.Commons
import "../theme"
import "../components"
import "../IslandLogic.js" as IslandLogic

// The open view's news from omarchy-buddy-say and omarchy-buddy-feed.
Column {
  id: view
  required property var app
  // The "Für dich" block's part (unread problems, no title) or the list below
  // it (IslandLogic.forYou).
  property bool forYou: false
  property var items: []
  property bool gap: false  // something above the title
  visible: !forYou || items.length > 0
  spacing: Theme.s(8)
  // Today at noon: the day groups change once a day, not with every tick of app.now.
  readonly property real today: {
    var d = new Date(app.now * 1000)
    return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12).getTime() / 1000
  }

  // By day (#183), the older days behind their row (#397); "Für dich" stays one list.
  readonly property var days: forYou ? [{ key: "", label: "", count: 0, open: true, name: "", today: true, items: items, more: "", moreName: "" }]
    : IslandLogic.newsDays(items, today, app.news.unfolded, Theme.lang, app.prefs.lastRead, app.prefs.readIds)
  readonly property var older: forYou ? null : IslandLogic.newsOlder(days, app.news.unfolded.older === true, Theme.lang)

  // open: what the row shows now (a day with an unread item is open by itself).
  function unfold(key, open) {
    var next = Object.assign({}, app.news.unfolded)
    next[key] = !open
    app.news.unfolded = next
    app.touch()
  }

  // A day's row ("Gestern  3"), today's "3 weitere heute" or "Zeige ältere
  // Neuigkeiten" (strong with unread ones): folds and unfolds.
  component FoldRow: Rectangle {
    id: row
    readonly property string probeOwner: "news"  // folding only shows (ProbeLogic.allows)
    property string text: ""
    property string count: ""
    property bool open: false
    property bool strong: false
    property alias name: rowMouse.name
    property alias key: rowMouse.key
    signal activated()
    width: parent ? parent.width : 0
    height: Math.max(Theme.s(36), rowLabel.implicitHeight + Theme.s(16))
    radius: Theme.radius
    color: rowMouse.containsMouse ? Util.alpha(Theme.fg, 0.06) : "transparent"

    Click {
      id: rowMouse
      anchors.fill: parent
      ringRadius: row.radius
      onActivated: row.activated()
    }
    Label {
      id: chevron
      x: Theme.s(23) - width / 2  // on the items' dots
      anchors.verticalCenter: parent.verticalCenter
      text: row.open ? "󰅀" : "󰅂"  // md-chevron-down, md-chevron-right
      color: Theme.muted
      font.pixelSize: Theme.fBody
      Accessible.ignored: true
    }
    Label {
      id: rowLabel
      x: Theme.s(46)  // with the items' titles
      width: rowCount.x - x - Theme.s(8)
      anchors.verticalCenter: parent.verticalCenter
      text: row.text
      elide: Text.ElideRight
      color: row.count || row.strong ? Theme.fg : Theme.muted
      font.pixelSize: row.count ? Theme.fBody : Theme.fCaption
      font.weight: row.strong ? Font.DemiBold : Font.Normal
      Accessible.ignored: true
    }
    Label {
      id: rowCount
      anchors { right: parent.right; rightMargin: Theme.s(12); verticalCenter: parent.verticalCenter }
      text: row.count
      color: Theme.muted
      font.pixelSize: Theme.fCaption
      font.features: { "tnum": 1 }
      Accessible.ignored: true
    }
  }

  SectionTitle {
    visible: !view.forYou
    text: Theme.t("news.title")
    link: view.app.news.checkLabel
    topPadding: view.gap ? Theme.s(6) : 0
    onLinkClicked: view.app.news.checkNow()
  }
  Label {
    readonly property string key: view.forYou ? "" : IslandLogic.newsEmpty(view.app.news.items, view.today)
    visible: key !== ""
    text: key && Theme.t(key)
    color: Theme.muted
  }
  Item {
    visible: view.items.length > 0
    width: view.width
    height: newsList.implicitHeight + Theme.s(8)
    clip: true  // while the height follows a fold
    Behavior on height { NumberAnimation { duration: Theme.reduceMotion ? 0 : 220; easing.type: Easing.OutCubic } }

    Column {
      id: newsList
      x: Theme.s(4); y: Theme.s(4)
      width: parent.width - Theme.s(8)

      Repeater {
        model: IslandLogic.newsRows(view.days, view.older)

        Column {
          id: day
          required property var modelData
          width: newsList.width

          FoldRow {
            visible: !!day.modelData.older
            text: visible ? day.modelData.older.text : ""
            open: visible && day.modelData.older.open
            strong: visible && day.modelData.older.unread > 0
            name: visible ? day.modelData.older.name : ""
            key: "news|older"
            onActivated: view.unfold("older", open)
          }
          FoldRow {
            visible: !day.modelData.today && !day.modelData.older
            text: day.modelData.label
            count: String(day.modelData.count)
            open: day.modelData.open
            name: day.modelData.name
            key: "day|" + day.modelData.key
            onActivated: view.unfold(day.modelData.key, day.modelData.open)
          }
          Repeater {
            model: day.modelData.items

            Rectangle {
              id: item
              required property var modelData
              readonly property bool unread: IslandLogic.newsUnread(modelData, view.app.prefs.lastRead, view.app.prefs.readIds)
              readonly property string newsId: IslandLogic.newsId(modelData)
              readonly property bool open: !!view.app.news.unfolded["news|" + newsId]
              // "open", "unfold", "fold" or "" (#248: a cut-off text without a link unfolds).
              readonly property string click: IslandLogic.newsClick(modelData, titleLabel.truncated || bodyLabel.truncated, open, Theme.lang)
              width: newsList.width
              height: itemContent.implicitHeight + Theme.s(16)
              radius: Theme.radius
              // Flat (#193, B7): unread shows in the title's weight, the pointer as a surface.
              color: itemMouse.containsMouse && click !== "" ? Util.alpha(Theme.fg, 0.06) : "transparent"

              Click {
                id: itemMouse
                anchors.fill: parent
                enabled: item.click !== ""
                ringRadius: item.radius
                name: IslandLogic.newsName(item.modelData, item.unread, Theme.lang)
                  + (item.click === "unfold" || item.click === "fold" ? ", " + Theme.t("a11y." + item.click) : "")
                key: "news|" + item.newsId
                onActivated: {
                  if (item.click !== "open") { view.unfold("news|" + item.newsId); return }
                  view.app.activate(item.modelData); view.app.opened = false
                }
              }
              Row {
                id: itemContent
                anchors { left: parent.left; right: parent.right; verticalCenter: parent.verticalCenter; leftMargin: Theme.s(12); rightMargin: Theme.s(12) }
                spacing: Theme.s(12)

                Item {
                  width: Theme.s(22); height: width
                  // An agent's news (#282): its letter circle instead of the dot, the
                  // level (IslandLogic.levelMark) as a mark at its corner.
                  Initial {
                    id: agentInitial
                    name: IslandLogic.agentName(item.modelData.source)
                    size: parent.width
                    Rectangle {
                      visible: levelMark.text !== ""
                      anchors { right: parent.right; bottom: parent.bottom; margins: -Theme.s(4) }
                      width: Theme.s(12); height: width; radius: width / 2
                      color: Theme.bg
                      Label {
                        id: levelMark
                        anchors.centerIn: parent
                        text: IslandLogic.levelMark(item.modelData.level)
                        color: Theme.levelColor(item.modelData.level)
                        font.pixelSize: Theme.s(11)
                        Accessible.ignored: true  // the name says it
                      }
                    }
                  }
                  // A problem also by its shape (md-alert-circle, md-alert), not only the colour.
                  Rectangle {
                    visible: !agentInitial.visible
                    x: (parent.width - width) / 2; y: (senderLine.height - height) / 2
                    width: Theme.s(8); height: width; radius: width / 2
                    color: problemMark.visible ? "transparent" : Theme.levelColor(item.modelData.level)
                    Label {
                      id: problemMark
                      visible: text !== ""
                      anchors.centerIn: parent
                      text: item.modelData.level === "error" ? "󰀨" : item.modelData.level === "warn" ? "󰀦" : ""
                      color: Theme.levelColor(item.modelData.level)
                      font.pixelSize: Theme.fBody
                      Accessible.ignored: true  // the name says it
                    }
                  }
                }
                Column {
                  width: parent.width - Theme.s(34)
                  spacing: Theme.s(2)
                  // Where it comes from as a sender line, the time on the right (#193, B6: no "Coding · 17:14").
                  Item {
                    id: senderLine
                    width: parent.width
                    height: Math.max(sender.implicitHeight, doneNews.visible ? doneNews.implicitHeight : 0)
                    Label {
                      id: sender
                      anchors.verticalCenter: parent.verticalCenter
                      width: Math.min(implicitWidth, meta.x - Theme.s(12))
                      text: IslandLogic.sourceName(item.modelData.source, Theme.lang)
                      elide: Text.ElideRight
                      font.pixelSize: Theme.fCaption
                      color: Theme.muted
                    }
                    Label {
                      id: meta
                      anchors.right: doneNews.visible ? doneNews.left : parent.right
                      anchors.rightMargin: doneNews.visible ? Theme.s(12) : 0
                      anchors.verticalCenter: parent.verticalCenter
                      text: view.app.when(IslandLogic.newsTime(item.modelData))
                      font.pixelSize: Theme.fCaption
                      font.features: { "tnum": 1 }
                      color: Theme.muted
                    }
                    // Out of "Für dich" (#178): news cannot be deleted, it stays below.
                    Link {
                      id: doneNews
                      visible: view.forYou
                      anchors.right: parent.right
                      anchors.verticalCenter: parent.verticalCenter
                      text: "󰅖"
                      name: Theme.t("a11y.done", item.modelData.title || "")
                      key: "done|" + IslandLogic.newsId(item.modelData)
                      font.pixelSize: Theme.fBody
                      reach: Theme.s(10)
                      onActivated: view.app.markDone(item.modelData)
                    }
                  }
                  Label {
                    id: titleLabel
                    width: parent.width
                    text: item.modelData.title || ""
                    font.weight: item.unread ? Font.DemiBold : Font.Normal
                    wrapMode: item.open ? Text.WrapAtWordBoundaryOrAnywhere : Text.NoWrap
                    elide: Text.ElideRight
                  }
                  Label {
                    id: bodyLabel
                    visible: text !== ""
                    width: parent.width
                    text: item.modelData.body || ""
                    wrapMode: Text.WrapAtWordBoundaryOrAnywhere
                    maximumLineCount: item.open ? 999 : 2
                    elide: Text.ElideRight
                    color: Theme.muted
                    font.pixelSize: Theme.fCaption
                  }
                  Column {
                    visible: newsButton.label !== ""
                    topPadding: Theme.s(6)
                    ActionButton {
                      id: newsButton
                      strong: false  // quiet in the list; pop-ups keep the bright one
                      label: IslandLogic.actionLabel(item.modelData.action, Theme.lang)
                      key: "newsButton|" + IslandLogic.newsId(item.modelData)
                      onClicked: { view.app.runAction(item.modelData); view.app.opened = false }
                    }
                  }
                }
              }
            }
          }
          FoldRow {
            visible: day.modelData.more !== ""
            text: day.modelData.more
            open: !!view.app.news.unfolded[day.modelData.key]
            name: day.modelData.moreName
            key: "day|" + day.modelData.key + "|more"
            onActivated: view.unfold(day.modelData.key, open)
          }
        }
      }
    }
  }
}
