"""Draws the MIDDLEOUT pixel wordmark as an SVG (python scripts/banner.py docs/banner.svg) and prints the terminal logo for src/ui.ts."""
import sys

FONT = {
    "M": ["##....##", "###..###", "########", "##.##.##", "##....##", "##....##", "##....##", "##....##"],
    "I": ["######", "######", "..##..", "..##..", "..##..", "..##..", "######", "######"],
    "D": ["######.", "#######", "##...##", "##...##", "##...##", "##...##", "#######", "######."],
    "L": ["##.....", "##.....", "##.....", "##.....", "##.....", "##.....", "#######", "#######"],
    "E": ["#######", "#######", "##.....", "######.", "######.", "##.....", "#######", "#######"],
    "O": [".#####.", "#######", "##...##", "##...##", "##...##", "##...##", "#######", ".#####."],
    "U": ["##...##", "##...##", "##...##", "##...##", "##...##", "##...##", "#######", ".#####."],
    "T": ["########", "########", "...##...", "...##...", "...##...", "...##...", "...##...", "...##..."],
}
WORD = "MIDDLEOUT"
ROWS = 8

def grid():
    rows = [""] * ROWS
    for i, ch in enumerate(WORD):
        for r in range(ROWS):
            rows[r] += FONT[ch][r] + ("." if i < len(WORD) - 1 else "")
    return rows

def svg(path):
    g = grid()
    px, w, h = 16, 1280, 300
    tw, th = len(g[0]) * px, ROWS * px
    ox, oy = (w - tw) // 2, (h - th) // 2
    rects = []
    for r, row in enumerate(g):
        c = 0
        while c < len(row):
            if row[c] == "#":
                start = c
                while c < len(row) and row[c] == "#":
                    c += 1
                rects.append(f'<rect x="{ox + start * px}" y="{oy + r * px}" width="{(c - start) * px}" height="{px}"/>')
            else:
                c += 1
    y0, y1 = oy, oy + th
    def ring(outer, inner, name):
        return (f'<feMorphology in="SourceAlpha" operator="dilate" radius="{outer}" result="{name}o"/>'
                f'<feMorphology in="SourceAlpha" operator="dilate" radius="{inner}" result="{name}i"/>'
                f'<feComposite in="{name}o" in2="{name}i" operator="out" result="{name}"/>')
    out = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" role="img" aria-label="Middleout">
<defs>
<linearGradient id="fill" gradientUnits="userSpaceOnUse" x1="0" y1="{y0}" x2="0" y2="{y1}">
<stop offset="0" stop-color="#bae6fd"/><stop offset=".25" stop-color="#bae6fd"/>
<stop offset=".25" stop-color="#7dd3fc"/><stop offset=".5" stop-color="#7dd3fc"/>
<stop offset=".5" stop-color="#38bdf8"/><stop offset=".75" stop-color="#38bdf8"/>
<stop offset=".75" stop-color="#3b82f6"/><stop offset="1" stop-color="#3b82f6"/>
</linearGradient>
<filter id="echo" x="-10%" y="-40%" width="120%" height="180%">
{ring(6, 4, "a")}{ring(12, 10, "b")}
<feFlood flood-color="#60a5fa" result="ca"/><feComposite in="ca" in2="a" operator="in" result="ra"/>
<feFlood flood-color="#2563eb" result="cb"/><feComposite in="cb" in2="b" operator="in" result="rb"/>
<feMerge><feMergeNode in="rb"/><feMergeNode in="ra"/></feMerge>
</filter>
<g id="word" shape-rendering="crispEdges">{"".join(rects)}</g>
</defs>
<rect width="{w}" height="{h}" rx="10" fill="#0a0f1c"/>
<use href="#word" transform="translate(5 5)" filter="url(#echo)"/>
<use href="#word" fill="url(#fill)"/>
</svg>
'''
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(out)

def terminal():
    g = grid()
    lines = []
    for r in range(0, ROWS, 2):
        top, bottom = g[r], g[r + 1]
        lines.append("".join("█" if a == "#" and b == "#" else "▀" if a == "#" else "▄" if b == "#" else " " for a, b in zip(top, bottom)).rstrip())
    return lines

if __name__ == "__main__":
    svg(sys.argv[1])
    for line in terminal():
        print(repr(line))
