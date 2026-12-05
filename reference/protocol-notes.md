# VSD N1 protocol notes

Byte-level notes for the VSD N1 / Stream Dock N1 (USB `5548:1002`), used to build `src/protocol.js`. The first sections come from the upstream Windows project ([DandanITman/UltimateVibeController](https://github.com/DandanITman/UltimateVibeController)) and are kept where they still hold. Section 5 records what was found on a real unit under Linux, and says where that differs from upstream. Where the two disagree, both are given and attributed.

Evidence is kept apart: what the hardware told us, what the vendor's own library hints at, and what other drivers do.

## 1. Measured on the real device

| | |
|---|---|
| USB | `5548:1002`, bcdDevice `0x0002` (each pad has its own serial) |
| USB product string | `HOTSPOTEKUSB HID DEMO` |
| Control channel | interface 0, HID usage page `0xFFA0`, usage `0x0001` |
| Second interface | keyboard + consumer control collections (the pad's own Numpad and Calculator modes type through it) |
| Output report | **1024 bytes** |
| Input report | **512 bytes** |
| Feature reports | not supported |
| Exclusive open | works from Node via `node-hid`, verified |
| Idle traffic | none; the pad sends nothing until you touch it |

Layout: **15 LCD keys in 3 columns x 5 rows**, 3 small screens in a strip above the grid, 2 round buttons, 1 rotary knob (the knob also presses).

## 2. From the vendor's own library

From symbols in the vendor's closed transport library. These are **function names**, so they show which operations exist and roughly how an upload is sequenced. They do not give byte values.

| Symbol | Almost certainly |
|---|---|
| `sendPicSizeCommand`, `sendLogoSizeCommand` | announce an image and its byte length before the pixel data |
| `sendPixmapEndCommand` | end of pixel data for one image |
| `getFinishCommand`, `getUploadFinishedCommand` | commit; makes the image appear |
| `getClearCommand`, `getClearAllCommand` | clear one key, clear every key |
| `addLampControlCommand` | brightness / backlight |
| `sendChangeDirectionCommand` | rotation |
| `sendDisconnectCommand` | clean shutdown |
| `addKeyboardDownCommand`, `addKeyboardUpCommand` | the pad's own keyboard passthrough |
| `sendBLEFCommand`, `getQUCMDCommand` | `BLEF` and `QUCMD` are literal tags |
| `addModeChangedCommand` | device mode switch |

One key image is therefore a three-phase upload: announce size, stream pixel data in chunks, commit. The library also keeps a per-model table of key count and image size (`keyCount`, `iconSize`, `DefaultResolution`), so those must not be copied from a sibling model.

## 3. The wire format

Implemented in `src/protocol.js`. Best evidence: the vendor's `StreamDock-Device-SDK` (`streamdockN1.cpp`, `StreamDockN1.py`) plus a disassembly of its `libtransport.so`, cross-checked against four community drivers on the same vendor ID.

No published source names `5548:1002`. The vendor's device table lists `5548:1000` as the VSDinside M18 and nothing at `1002`. The pad is treated as an N1 because the report sizes (513/1025 with the report ID), 15 LCD keys, 2 round buttons and 1 knob match `StreamDockN1` and nothing else.

### Framing

Every write is `[0x00 report ID] + payload + zero padding`, **1025 bytes total**. Short reports are silently ignored by the firmware.

### Commands (payload, before padding)

Every payload starts with `43 52 54 00 00` (`CRT\0\0`).

| Command | Bytes after the prefix |
|---|---|
| Mode | `4D 4F 44 00 00 <byte>` (`MOD`; see section 5) |
| Wake | `44 49 53` (`DIS`) |
| Sleep | `48 41 4E` (`HAN`) |
| Brightness | `4C 49 47 00 00 <0-100>` (`LIG`, value at offset 10 of the payload) |
| Clear | `43 4C 45 00 00 00 <slot>` (`CLE`, slot at offset 11, `FF` = all) |
| Commit | `53 54 50` (`STP`) |
| Keep-alive | `43 4F 4E 4E 45 43 54` (`CONNECT`) |
| Image header | `42 41 54 <len BE32> <slot>` (`BAT`) |
| Goodbye | `43 4C 45 00 00 44 43` |

Brightness writes offset 10, clear writes offset 11. Not a typo; confirmed in both disassemblies.

### Images

96x96 baseline JPEG, RGB, **no rotation, no flip**, at or under 9000 bytes (the app lowers JPEG quality until it fits). Header, then headerless 1024-byte chunks, then `STP`. Nothing appears until the commit.

Key slots are **1-based row-major from the top-left**, 1..15; the N1 does not override `getImageKeyValue()`. Slots 16-18 are the three strip screens (80x80 per the vendor SDK; its skin path says 64x64).

### Input (512 bytes, no report ID byte)

| Byte | Meaning |
|---|---|
| 0-2 | `41 43 4B` (`ACK`) |
| 5-6 | `4F 4B` (`OK`) |
| 9 | control id |
| 10 | `01` press, `00` release |

| Control id | What |
|---|---|
| `0x01`-`0x0F` | LCD keys 1-15 |
| `0x1E`, `0x1F` | the two round buttons (upstream; not re-checked on the Linux unit; which is physically left is unprobed) |
| `0x23` | knob press |
| `0x32` / `0x33` | knob turn left / right |
| `0x00` | filler, ignore |
| `0xFF` | write acknowledgement, ignore |

**The trap:** for a knob turn, byte 10 is **always `0x00`**. Decoding that as "not pressed" makes the knob silently dead. One report per detent, no step count.

Companion's `N1.ts` lists the control ids in decimal (30, 31, 35, 50, 51); 30 decimal is `0x1E`, so that is correct. `protocol.js` accepts both those and the sibling models' `0x30`/`0x31`/`0x35`/`0x50`/`0x51`; the two sets do not overlap.

### Do not touch

`LOG` writes the boot logo **to ROM** and the vendor's own comment says bad data may brick the device. `M_V` page switching looks copy-pasted from another product. Neither is used.

## 4. Modes, the init order, and what upstream found

The pad has modes. Upstream's unit booted showing its Calculator face (`Num + -` / `7 8 9` / `4 5 6` / `1 2 3` / `0 . Enter`, with `*` and `/` on the strip). In Calculator and Numpad modes the firmware owns the screens and ignores `BAT`, and key presses go out as keystrokes on interface 1, not as reports on the vendor channel. That explains "every write accepted, nothing drawn, no input reports".

**Brightness (`LIG`) works in every mode**, so it cannot tell you whether the mode is right.

Upstream reports that `CONNECT` must be sent before `MOD`, with pauses, and that `MOD 0x33` then switches the pad into the mode the app draws on. Their working order:

```
sleep 150 ms
CONNECT
sleep 300 ms
CONNECT
MOD 0x33
sleep 300 ms
DIS, LIG <pct>, CLE 0xFF
sleep 200 ms
STP
sleep 300 ms
CONNECT          (then every 2 s)
```

The vendor SDK starts its heartbeat before calling `switchMode`, which matches. One community driver says `CONNECT` "takes the device out of its idle demo mode".

Diagnosis order for any of this: does `LIG` change the backlight (framing); do key presses arrive on the vendor channel (mode); only then worry about image bytes.

## 5. Linux findings

Found on one real unit (USB `5548:1002`, `lsusb` product `HOTSPOTEKUSB HID DEMO`) on Linux in December 2026.

### Mode selection: the MOD command did nothing

- **On the unit tested on Linux**, the firmware ignored `MOD`. Bytes `0x31` through `0x35` were tried, both into and out of Console mode, with no effect. **Upstream reports** `MOD 0x33` works on theirs. `src/protocol.js` still sends it at startup (`modeByte`, default `0x33`), which is harmless where it is ignored.
- Mode is changed from the pad's own knob menu: press and hold the knob and rotate. The modes are Numpad, Calculator and Console. Console is only offered while a host is sending `CONNECT` heartbeats. This is consistent with upstream's "CONNECT unlocks it" observation, but on this unit the host cannot make the switch itself.
- In Console mode with no host drawing, the pad shows a blank screen or a "VSD Inside" logo.
- In Numpad mode the pad types digits into whichever window has focus, as a keyboard.

### What the pad reports in Console mode

| Report | Meaning |
|---|---|
| ids `0x01`-`0x0F`, state `01` / `00` | keys down / up |
| ids `0x32` / `0x33`, state always `00` | knob left / right (confirms upstream's trap) |
| id `0x23`, state `0x02` | the user just picked Console mode in the knob menu |
| ids `0xAA`, `0xBB`, `0xCC` | sent while scrolling the knob menu; ignored |
| an `ACK` report echoing `LIG` | acknowledgement of a brightness write, in every mode |

After the `0x23` / `0x02` report the pad blanks its own screen. Drawing immediately is wiped, so the app waits 1 s, then sends wake (`DIS`), clear-all, and repaints every key and strip screen.

### Reading input on Linux

node-hid's `'data'` event reader runs a worker thread inside `hid_read_timeout`. On Linux hidraw, `HID.close()` frees the handle while that thread still uses it, and the process segfaults. The app polls `readTimeout(0)` from the main thread every 5 ms instead.

### Permissions

hidraw nodes need permission for your user. Most distributions need a udev rule; `udev/70-coding-deck.rules` tags the pad with `uaccess`. On the development machine the permissions were already open, so the rule has not been checked here.

## 6. Still unconfirmed

- **Key pixel size.** 96 is the vendor SDK's N1 value, but third-party drivers say 100. A wrong size shows as cropped or undersized art, not failure. Set `keyPx` in config.
- **Slot numbering.** Identity is expected. If "1" lands bottom-left, set `"slotScheme": "flip-rows"`.
- **Which round button is `0x1E`.**
- Whether the pad keeps Console mode across unplugging or power loss.

## 7. How to confirm anything on the hardware

```bash
node tools/probe.js            # list the pad's HID interfaces
node tools/probe.js watch      # dump input reports, changed bytes marked with *
node tools/probe.js send 43 52 54 00 00 44 49 53   # write one raw output report (DIS, wake)
```

`watch` is how the key, button and knob offsets get pinned down: press each control in turn and read off which byte moved. Do that before trusting any offset taken from a sibling model. `node tools/learn.js` automates it and writes `reference/input-map.json`, which `protocol.js` prefers over built-in offsets.
