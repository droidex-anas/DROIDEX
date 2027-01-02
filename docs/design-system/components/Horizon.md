# Horizon

The picture on top of everything that links this computer with another device. Its light is the connection, so the picture says where you stand before you read a word. Code: `Horizon` with `MacBook`, `Display`, `MacMini` and `ScenePhone` (`src/features/scenes/`).

**The light**
- It stands behind this computer alone while it waits, comes nearer while the other one asks, and reaches both once they are linked (`stage`).
- Day in the light theme, night in the dark one.
- In a list, `DeviceTile` shows one device by day while it is connected or allowed and by night while it is not, in both themes.
- It is soft: no hard edge, line or band in it. Use it only for a connection. A gradient without a meaning is decoration, and DROIDEX has none.

**The machines**
- This computer is the MacBook on the left. The other one is a display, a Mac mini for a worker, or an iPhone.
- On their screens is the real app with sample content. Take the pictures again when the app's look changes.
- A screen that is off, or the Mac mini's dark light, means it was not heard from or is not linked yet. A phone's screen comes on the same way.

**With words**
- `PictureDialog` and `PictureCard` put it on top, over one centred title, one line and one thing to do. The steps of a dialog change under the same picture.
- It is hidden from screen readers, so the words must say the same.
- A window lower than 720 gets a smaller picture, so the button stays in view.
