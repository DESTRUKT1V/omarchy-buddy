import QtQuick
import "../theme"

// A small heading above a group, optionally with a link on the right.
Item {
  id: section
  property string text: ""
  property string note: ""
  property string link: ""
  property string linkName: link
  property real topPadding: 0
  signal linkClicked()
  width: parent ? parent.width : 0
  height: sectionLabel.implicitHeight + topPadding

  Label {
    id: sectionLabel
    x: Theme.s(4)
    y: section.topPadding
    text: section.text
    font.pixelSize: Theme.fCaption
    font.weight: Font.DemiBold
    color: Theme.muted
    Accessible.role: Accessible.Heading
  }
  // Small beside it: what the group holds right now ("3 arbeiten, 2 ruhen").
  Label {
    visible: section.note !== ""
    anchors { left: sectionLabel.right; leftMargin: Theme.s(8); baseline: sectionLabel.baseline }
    text: section.note
    font.pixelSize: Theme.fCaption
    font.features: { "tnum": 1 }
    color: Theme.muted
  }
  Link {
    visible: section.link !== ""
    anchors.right: parent.right
    anchors.rightMargin: Theme.s(4)
    y: section.topPadding
    text: section.link
    name: section.linkName
    reach: Theme.s(8)
    onActivated: section.linkClicked()
  }
}
