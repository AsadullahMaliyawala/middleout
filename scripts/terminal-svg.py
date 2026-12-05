"""Renders coloured terminal output (ANSI codes on stdin) as an SVG terminal window for the README.

    FORCE_COLOR=1 mo --help | python scripts/terminal-svg.py "mo --help" > docs/help.svg
"""
import html
import re
import sys

FG = {30: "#4b5563", 31: "#f87171", 32: "#4ade80", 33: "#facc15", 34: "#3b82f6", 35: "#c084fc", 36: "#22d3ee", 37: "#e5e7eb",
      90: "#6b7280", 91: "#fca5a5", 92: "#86efac", 93: "#fde047", 94: "#60a5fa", 95: "#e879f9", 96: "#67e8f9", 97: "#ffffff"}
BG = {40: "#000000", 41: "#dc2626", 42: "#16a34a", 43: "#eab308", 44: "#2563eb", 45: "#9333ea", 46: "#0891b2", 47: "#e5e7eb"}
TEXT, BACK = "#d1d5db", "#0d1117"
CW, LH, FS, PAD, BAR = 8.4, 19, 14, 18, 34
BLOCKS = {"█": (0, 1), "▀": (0, 0.5), "▄": (0.5, 1)}


def runs(line):
    """Splits a line into (text, style) runs, following the SGR codes Middleout uses."""
    style, out = {}, []
    for part in re.split(r"(\x1b\[[0-9;]*m)", line):
        if part.startswith("\x1b["):
            for code in [int(c or 0) for c in part[2:-1].split(";")]:
                if code == 0:
                    style = {}
                elif code == 1:
                    style["bold"] = True
                elif code == 2:
                    style["dim"] = True
                elif code == 22:
                    style.pop("bold", None), style.pop("dim", None)
                elif code == 39:
                    style.pop("fg", None)
                elif code == 49:
                    style.pop("bg", None)
                elif code in FG:
                    style["fg"] = FG[code]
                elif code in BG:
                    style["bg"] = BG[code]
        elif part:
            out.append((part, dict(style)))
    return out


def render(lines, title):
    cols = max([len(re.sub(r"\x1b\[[0-9;]*m", "", l)) for l in lines] + [60])
    w, h = int(cols * CW + PAD * 2), BAR + PAD + len(lines) * LH + PAD // 2
    body = []
    for row, line in enumerate(lines):
        y, x = BAR + PAD + row * LH, 0
        for text, s in runs(line):
            fill, opacity = s.get("fg", TEXT), ' opacity="0.55"' if s.get("dim") else ""
            if "bg" in s:
                body.append(f'<rect x="{PAD + x * CW:.1f}" y="{y - LH + 4}" width="{len(text) * CW:.1f}" height="{LH}" rx="2" fill="{s["bg"]}"/>')
            plain = ""
            for i, ch in enumerate(text + "\0"):
                if ch in BLOCKS or ch == "\0":
                    if plain.strip():
                        start = x + i - len(plain)
                        weight = ' font-weight="700"' if s.get("bold") else ""
                        body.append(f'<text x="{PAD + start * CW:.1f}" y="{y}" fill="{fill}"{weight}{opacity} textLength="{len(plain) * CW:.1f}" '
                                    f'lengthAdjust="spacingAndGlyphs" xml:space="preserve">{html.escape(plain)}</text>')
                    plain = ""
                    if ch in BLOCKS:
                        top, bottom = BLOCKS[ch]
                        body.append(f'<rect x="{PAD + (x + i) * CW:.1f}" y="{y - LH + 4 + top * LH:.1f}" width="{CW + 0.3:.1f}" height="{(bottom - top) * LH + 0.3:.1f}" fill="{fill}"{opacity}/>')
                else:
                    plain += ch
            x += len(text)
    dots = "".join(f'<circle cx="{PAD + i * 20}" cy="{BAR // 2}" r="6" fill="{c}"/>' for i, c in enumerate(["#ff5f57", "#febc2e", "#28c840"]))
    return f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" font-family="ui-monospace,SFMono-Regular,Menlo,Consolas,monospace" font-size="{FS}">
<rect width="{w}" height="{h}" rx="10" fill="{BACK}" stroke="#30363d"/>
<path d="M0 {BAR}H{w}" stroke="#30363d"/>{dots}
<text x="{w / 2}" y="{BAR / 2 + 5}" fill="#8b949e" text-anchor="middle" font-size="13">{html.escape(title)}</text>
{chr(10).join(body)}
</svg>
'''


if __name__ == "__main__":
    text = sys.stdin.buffer.read().decode("utf-8").replace("\r", "")
    sys.stdout.buffer.write(render(text.rstrip("\n").split("\n"), sys.argv[1] if len(sys.argv) > 1 else "").encode("utf-8"))
