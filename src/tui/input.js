/**
 * Pure raw-mode terminal input parser:
 * - Standard keys, arrows, Home/End, PageUp/PageDown, Ctrl combos, Shift+Enter
 * - Bracketed paste (\x1b[200~ ... \x1b[201~) across chunks
 * - SGR mouse wheel (\x1b[<64;x;yM / \x1b[<65;x;yM)
 */

const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";

export function createInputParser() {
  let inPaste = false;
  let pasteBuffer = "";

  return function parseChunk(chunk) {
    const str = typeof chunk === "string" ? chunk : chunk.toString("utf8");
    const events = [];
    let i = 0;

    while (i < str.length) {
      if (inPaste) {
        const endIdx = str.indexOf(PASTE_END, i);
        if (endIdx === -1) {
          pasteBuffer += str.slice(i);
          break;
        }
        pasteBuffer += str.slice(i, endIdx);
        inPaste = false;
        events.push({ type: "paste", text: pasteBuffer.replace(/\r\n/g, "\n").replace(/\r/g, "\n") });
        pasteBuffer = "";
        i = endIdx + PASTE_END.length;
        continue;
      }

      // Bracketed paste start
      if (str.startsWith(PASTE_START, i)) {
        inPaste = true;
        pasteBuffer = "";
        i += PASTE_START.length;
        continue;
      }

      const code = str.charCodeAt(i);

      // Escape sequences
      if (code === 0x1b) {
        if (i + 1 >= str.length) {
          events.push({ type: "key", name: "escape" });
          i++;
          continue;
        }

        const rest = str.slice(i);

        // SGR mouse event: \x1b[<btn;x;yM or m
        const mouseMatch = rest.match(/^\x1b\[<(\d+);(\d+);(\d+)([Mm])/);
        if (mouseMatch) {
          const btn = Number(mouseMatch[1]);
          const x = Number(mouseMatch[2]);
          const y = Number(mouseMatch[3]);
          const pressed = mouseMatch[4] === "M";
          if (pressed && btn === 64) {
            events.push({ type: "mouse", action: "wheel_up", x, y });
          } else if (pressed && btn === 65) {
            events.push({ type: "mouse", action: "wheel_down", x, y });
          }
          i += mouseMatch[0].length;
          continue;
        }

        // Kitty / modern terminal Shift+Enter: \x1b[13;2u or \x1b[27;2;13~
        const shiftEnterMatch = rest.match(/^\x1b\[(?:13;2u|27;2;13~)/);
        if (shiftEnterMatch) {
          events.push({ type: "key", name: "enter", shift: true });
          i += shiftEnterMatch[0].length;
          continue;
        }

        // CSI sequences: \x1b[...
        const csiMatch = rest.match(/^\x1b\[([0-9;]*)([A-Za-z~])/);
        if (csiMatch) {
          const params = csiMatch[1];
          const final = csiMatch[2];
          const shift = params.includes(";2");
          const ctrl = params.includes(";5");
          const alt = params.includes(";3");

          if (final === "A") events.push({ type: "key", name: "up", shift, ctrl, alt });
          else if (final === "B") events.push({ type: "key", name: "down", shift, ctrl, alt });
          else if (final === "C") events.push({ type: "key", name: "right", shift, ctrl, alt });
          else if (final === "D") events.push({ type: "key", name: "left", shift, ctrl, alt });
          else if (final === "H") events.push({ type: "key", name: "home", shift, ctrl, alt });
          else if (final === "F") events.push({ type: "key", name: "end", shift, ctrl, alt });
          else if (final === "Z") events.push({ type: "key", name: "tab", shift: true });
          else if (final === "~") {
            if (params === "1" || params === "7") events.push({ type: "key", name: "home" });
            else if (params === "4" || params === "8") events.push({ type: "key", name: "end" });
            else if (params === "3") events.push({ type: "key", name: "delete" });
            else if (params === "5") events.push({ type: "key", name: "pageup" });
            else if (params === "6") events.push({ type: "key", name: "pagedown" });
          }
          i += csiMatch[0].length;
          continue;
        }

        // SS3 sequences: \x1bOA .. \x1bOH
        const ss3Match = rest.match(/^\x1bO([A-HF])/);
        if (ss3Match) {
          const map = { A: "up", B: "down", C: "right", D: "left", H: "home", F: "end" };
          events.push({ type: "key", name: map[ss3Match[1]] });
          i += ss3Match[0].length;
          continue;
        }

        // Alt+Enter (\x1b\r or \x1b\n)
        if (str[i + 1] === "\r" || str[i + 1] === "\n") {
          events.push({ type: "key", name: "enter", alt: true });
          i += 2;
          continue;
        }

        // Unknown escape sequence: consume ESC + next char to avoid stray text
        events.push({ type: "key", name: "escape" });
        i += 2;
        continue;
      }

      // Control characters
      if (code === 0x0d) {
        events.push({ type: "key", name: "enter" });
        i++;
        continue;
      }
      if (code === 0x0a) {
        // Ctrl+J or LF -> newline in composer
        events.push({ type: "key", name: "j", ctrl: true });
        i++;
        continue;
      }
      if (code === 0x09) {
        events.push({ type: "key", name: "tab" });
        i++;
        continue;
      }
      if (code === 0x7f || code === 0x08) {
        events.push({ type: "key", name: "backspace" });
        i++;
        continue;
      }
      if (code >= 0x01 && code <= 0x1a) {
        const letter = String.fromCharCode(code + 96);
        events.push({ type: "key", name: letter, ctrl: true });
        i++;
        continue;
      }

      // Printable UTF-16 code point (handles surrogate pairs / emoji)
      const cp = str.codePointAt(i);
      const ch = String.fromCodePoint(cp);
      if (cp >= 0x20) {
        events.push({ type: "key", name: "char", ch });
      }
      i += ch.length;
    }

    return events;
  };
}
