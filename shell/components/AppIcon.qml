import QtQuick

// An app icon (theme name or file); hidden when there is none.
Image {
  property int size: 16
  visible: status === Image.Ready
  width: size; height: size
  sourceSize.width: size * 2; sourceSize.height: size * 2
  fillMode: Image.PreserveAspectFit
  asynchronous: !String(source).startsWith("image://")  // #541, omacom/omarchy#16176: image:// off the main thread can crash the shell
  smooth: true
}
