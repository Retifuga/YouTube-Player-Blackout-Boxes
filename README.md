<img width="640" height="360" src="https://github.com/user-attachments/assets/ccc19605-8b98-4e10-a89b-e7c2a7814568" />

# YouTube Blackout Boxes

A browser userscript that lets you place solid black (`#000000`) overlays on YouTube videos/livestreams to tune out visual noise and hide distracting screen elements.

<img width="197" height="300" alt="menu" src="https://github.com/user-attachments/assets/d3b63f7c-4ab3-416e-bf78-19cc7ee72cc4" />

## Key Highlights

- **Built-in Player Button**: Inserts an overlay toggle right next to YouTube's Theater Mode icon for quick access in standard, theater, or fullscreen views.
- **Responsive Frame Scaling**: Saves coordinates as percentages of the actual rendered video area, automatically adjusting for black bars when you resize the window.
- **8-Edge Resize & Snapping**: Move boxes from the center or pull any side or corner to resize, with magnetic snapping to video borders and nearby boxes (hold `Alt` to disable snap).
- **Per-Channel Layouts**: Save multiple named configurations per YouTube channel (by handle or channel ID). Saving your first layout automatically generates a blank `none` preset for fast toggling, and removing your last custom layout cleans up `none` too.
- **Click-Through Lock**: Freeze boxes in place so mouse clicks pass straight through to the video player.
- **Overlay Layer Control**: Toggle whether YouTube's info cards and screen elements appear over your boxes or stay hidden underneath.
- **JSON Backup & Restore**: Export all channel presets and settings into a `.json` file to transfer between browsers or computers.

## Controls & Hotkeys

- **Open Menu**: Click the square icon beside the **Theater Mode** button in the bottom-right player bar.
- **Add Box**: Select **Create Blocking Window** from the player menu or your userscript extension dropdown.
- **Move / Resize**: Drag the interior to reposition, or drag any of the 8 borders/corners to resize (`Alt` skips snapping).
- **Fine-Tune Position**: Click a box to highlight it with a red border, then tap the **Arrow Keys** to shift it 1px at a time.
- **Deselect**: Press `D` or `Esc` (also closes open menus).
- **Remove Single Box**: Right-click a box and choose **Delete Window**.
- **Switch Channel Presets**: Press `\` (Backslash) or pick **Cycle Next Preset** in the menu.

## Setup

1. Install a userscript manager extension for your browser:
   - [Tampermonkey](https://www.tampermonkey.net/) (Chrome, Edge, Firefox, Safari, Opera)
   - [Violentmonkey](https://violentmonkey.github.io/) (Chrome, Edge, Firefox)
2. Open the `.user.js` file in this repository and click **Raw** (or copy the script contents into a new userscript in your extension dashboard).
3. Reload any open `youtube.com` video or live tab (`/shorts/` and `/embed/` routes are excluded).

## Also Available For

- [YouTube Player Blackout Boxes](https://github.com/Retifuga/YouTube-Player-Blackout-Boxes)
- [Twitch Player Blackout Boxes](https://github.com/Retifuga/Twitch-Player-Blackout-Boxes)
- [Kick Player Blackout Boxes](https://github.com/Retifuga/Kick-Player-Blackout-Boxes)
- [Rumble Player Blackout Boxes](https://github.com/Retifuga/Rumble-Player-Blackout-Boxes)
- [Niconico Player Blackout Boxes](https://github.com/Retifuga/Niconico-Player-Blackout-Boxes)
- [TwitCasting Player Blackout Boxes](https://github.com/Retifuga/TwitCasting-Player-Blackout-Boxes)
- [SOOP Player Blackout Boxes](https://github.com/Retifuga/SOOP-Player-Blackout-Boxes)
- [CHZZK Player Blackout Boxes](https://github.com/Retifuga/CHZZK-Player-Blackout-Boxes)
- [Bilibili Player Blackout Boxes](https://github.com/Retifuga/Bilibili-Player-Blackout-Boxes)

## Credits

Created by Retifuga with assistance from Google Gemini
