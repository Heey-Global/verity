#!/usr/bin/env python3
"""Mockups for the agents concept (Verity as assistant + the Quality role).

Built against docs/design-system.md: color roles of the dark theme, derived
transparencies (6 % / 14 % / 35 %), the type ramp, the spacing scale, radii,
tonal primary button (one per screen), Feather line icons, tags and
dot-and-word status. App UI copy is English like the app; the captions are German.
Inter is not available in the render sandbox, so DejaVu Sans stands in.

Run: see README.md in this directory.
"""
import base64
from pathlib import Path
from xml.sax.saxutils import escape

S = 1.5  # px per pt

# Roles, dark theme (design-system §2)
C = dict(
    background="#07080d", surface="#0c0e17", surfaceAlt="#111422", border="#22263a",
    text="#f5f5f8", textMuted="#a5a8b8", textFaint="#80849a", action="#18c8f5",
    actionLabel="#6fdcf8", signature="#ff18b7", success="#2ee6a6", attention="#ff5c8a",
)
CANVAS = "#141628"
FONT = "DejaVu Sans"
STRENGTH = {"neutral": 0.06, "fill": 0.14, "border": 0.35}

# Type ramp (design-system §3): size pt, bold, default color
TYPE = {
    "display": (28, True, "text"), "title": (20, True, "text"), "row": (16, True, "text"),
    "body": (15, False, "text"), "bodySmall": (14, False, "text"), "button": (15, True, "action"),
    "subtitle": (13, False, "textMuted"), "footnote": (12, False, "textFaint"),
    "caption": (10, False, "textMuted"), "label": (11, True, "textMuted"),
    "eyebrow": (11, True, "signature"),
}

# Sheets land in the directory the generator runs from, so they can go straight to the
# design pages that show them. See README.md.
OUT = Path.cwd()
# Embedded, so a sheet carries no local path and renders wherever it is opened.
VMARK = "data:image/png;base64," + base64.b64encode(
    (Path(__file__).resolve().parent.parent / "website" / "site" / "assets" / "verity-mark.png").read_bytes()
).decode("ascii")


def tint(role, strength, over="surface"):
    """Pre-blended role transparency (the renderer ignores alpha)."""
    a = STRENGTH[strength]
    c = [int(C[role][i:i + 2], 16) for i in (1, 3, 5)]
    b = [int(C[over][i:i + 2], 16) for i in (1, 3, 5)]
    return "#" + "".join(f"{round(x * a + y * (1 - a)):02x}" for x, y in zip(c, b))


def col(v):
    return C.get(v, v)


# Feather icons (24 × 24, stroke 2)
ICONS = {
    "mic": '<path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/>'
           '<path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/>'
           '<line x1="8" y1="23" x2="16" y2="23"/>',
    "shield": '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
    "user": '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
    "check": '<polyline points="20 6 9 17 4 12"/>',
    "square": '<rect x="5" y="5" width="14" height="14" rx="2" ry="2"/>',
    "chevron-right": '<polyline points="9 18 15 12 9 6"/>',
    "chevron-left": '<polyline points="15 18 9 12 15 6"/>',
    "mail": '<path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/>'
            '<polyline points="22,6 12,13 2,6"/>',
    "check-square": '<polyline points="9 11 12 14 22 4"/>'
                    '<path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>',
    "send": '<line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/>',
    "corner": '<polyline points="15 10 20 15 15 20"/><path d="M4 4v7a4 4 0 0 0 4 4h12"/>',
    "x": '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>',
    "folder": '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>',
    # monochrome stand-in for the V mark as a custom SF Symbol (Control Center)
    "vmark": '<path d="M3 7c3-3 5 1 9 12C16 8 18 4 21 7"/>',
    "calendar": '<rect x="3" y="4" width="18" height="18" rx="2" ry="2"/>'
                '<line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/>'
                '<line x1="3" y1="10" x2="21" y2="10"/>',
}


# Stroke weight per icon; the V symbol needs more weight to hold up on grey controls.
ICON_SW = {"vmark": 3.6}


class Svg:
    def __init__(self, w, h):
        self.w, self.h, self.parts = w, h, []

    def add(self, s):
        self.parts.append(s)

    def rect(self, x, y, w, h, r=0, fill="none", stroke=None, sw=1, dash=None):
        st = f' stroke="{col(stroke)}" stroke-width="{sw * S}"' if stroke else ""
        if dash:
            st += f' stroke-dasharray="{dash}"'
        self.add(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{r * S}" ry="{r * S}" '
                 f'fill="{col(fill)}"{st}/>')

    def circle(self, cx, cy, r, fill="none", stroke=None, sw=1):
        st = f' stroke="{col(stroke)}" stroke-width="{sw * S}"' if stroke else ""
        self.add(f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="{col(fill)}"{st}/>')

    def line(self, x1, y1, x2, y2, stroke="border", sw=1):
        self.add(f'<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" stroke="{col(stroke)}" '
                 f'stroke-width="{sw * S}"/>')

    def t(self, x, y, s, style="body", color=None, anchor="start", size=None):
        """Text by type style; y is the baseline."""
        pt, bold, dc = TYPE[style]
        size = size or pt * S
        s_ = s.upper() if style in ("label", "eyebrow") else s
        ls = ""  # tracking omitted: the ImageMagick renderer overstretches letter-spacing
        self.add(f'<text x="{x}" y="{y}" font-family="{FONT}" font-size="{size}" '
                 f'font-weight="{"bold" if bold else "normal"}" fill="{col(color or dc)}" '
                 f'text-anchor="{anchor}"{ls}>{escape(s_)}</text>')

    def lines(self, x, y, rows, style="body", color=None):
        pt = TYPE[style][0]
        lh = pt * S * (1.5 if style == "body" else 1.43)
        for i, r in enumerate(rows):
            self.t(x, y + i * lh, r, style, color)
        return y + len(rows) * lh

    def icon(self, name, x, y, size, color):
        k = size / 24
        self.add(f'<g transform="translate({x},{y}) scale({k})" fill="none" stroke="{col(color)}" '
                 f'stroke-width="{ICON_SW.get(name, 2)}" stroke-linecap="round" stroke-linejoin="round">{ICONS[name]}</g>')

    def image(self, x, y, w, h, path):
        self.add(f'<image x="{x}" y="{y}" width="{w}" height="{h}" xlink:href="{path}"/>')

    def save(self, name):
        body = "\n".join(self.parts)
        (OUT / name).write_text(
            f'<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="{self.w}" height="{self.h}">'
            f'<rect width="100%" height="100%" fill="{CANVAS}"/>{body}</svg>', encoding="utf-8")


P = lambda v: v * S  # noqa: E731  pt → px

# ---------- components ----------


def tile(s, x, y, name, tappable=True, size=32, over="surface", intent=None):
    """Icon tile (§5.2): tappable = 14 % action, otherwise 6 % neutral."""
    if name == "V":
        # The assistant is Verity, so its tile carries the V mark instead of a Feather icon.
        s.rect(x, y, P(size), P(size), 10, fill=tint("text", "neutral", over))
        h = P(size) * 0.42
        s.image(x + (P(size) - h * 30 / 21) / 2, y + (P(size) - h) / 2, h * 30 / 21, h, VMARK)
        return
    role = intent or ("action" if tappable else "text")
    fill = tint(role, "fill" if (tappable or intent) else "neutral", over)
    icol = role if (tappable or intent) else "textMuted"
    s.rect(x, y, P(size), P(size), 10, fill=fill)
    isz = P(size) / 2
    s.icon(name, x + (P(size) - isz) / 2, y + (P(size) - isz) / 2, isz, icol)


def button(s, x, y, w, label, variant="primary", size="large", icon=None, over="surface"):
    """Button (§5.1): primary tonal, secondary surfaceAlt, text, destructive."""
    h = P(48 if size == "large" else 36)
    if variant == "primary":
        s.rect(x, y, w, h, 12, fill=tint("action", "fill", over), stroke=tint("action", "border", over))
        lc = "actionLabel"
    elif variant == "secondary":
        s.rect(x, y, w, h, 12, fill="surfaceAlt", stroke="border")
        lc = "text"
    else:
        lc = "action"
    cx = x + w / 2
    if icon:
        s.icon(icon, cx - P(10) - len(label) * P(4.2), y + h / 2 - P(8), P(16), lc)
        cx += P(10)
    s.t(cx, y + h / 2 + P(5), label, "button", lc, "middle")


def text_button(s, x, y, label, icon=None):
    if icon:
        s.icon(icon, x, y - P(12), P(16), "action")
        x += P(20)
    s.t(x, y, label, "button", "action")


def tag(s, x, y, label, tone="neutral", anchor="start", over="surface"):
    w = len(label) * P(8.4) + P(12)
    if anchor == "end":
        x -= w
    fill = tint("text", "neutral", over) if tone == "neutral" else tint(tone, "fill", over)
    s.rect(x, y, w, P(20), 6, fill=fill)
    s.t(x + P(6), y + P(14), label, "label", "textMuted" if tone == "neutral" else tone)


def dot_word(s, x, y, word, tone, anchor="start"):
    w = len(word) * P(7) + P(14)
    if anchor == "end":
        x -= w
    s.circle(x + P(4), y - P(4), P(4), fill=tone if tone != "neutral" else "textFaint")
    s.t(x + P(14), y, word, "subtitle", "textMuted")


def spinner_word(s, x, y, word, anchor="end"):
    w = len(word) * P(7) + P(18)
    if anchor == "end":
        x -= w
    s.circle(x + P(6), y - P(4), P(5), stroke="textMuted", sw=1.5)
    s.rect(x + P(6), y - P(12), P(6), P(6), 0, fill="surface")
    s.t(x + P(18), y, word, "subtitle", "textMuted")


def card(s, x, y, w, h, selected=False):
    s.rect(x, y, w, h, 16, fill="surface", stroke="action" if selected else "border")


def filter_chips(s, x, y, labels, selected=0, over="background"):
    for i, lab in enumerate(labels):
        w = len(lab) * P(7.6) + P(24)
        sel = i == selected
        s.rect(x, y, w, P(32), 16, fill=tint("action", "fill", over) if sel else over,
               stroke=tint("action", "border", over) if sel else "border")
        s.t(x + w / 2, y + P(21), lab, "bodySmall", "actionLabel" if sel else "textMuted", "middle")
        x += w + P(8)
    return x


def text_field(s, x, y, w, placeholder, h=48, value_rows=None):
    s.rect(x, y, w, P(h), 12, fill="surfaceAlt", stroke="border")
    if value_rows:
        s.lines(x + P(12), y + P(24), value_rows, "body")
    else:
        s.t(x + P(12), y + P(h) / 2 + P(5), placeholder, "body", "textFaint")


def composer(s, x, y, w, placeholder):
    text_field(s, x, y, w - P(48), placeholder)
    s.rect(x + w - P(40), y + P(4), P(40), P(40), 12, fill=tint("action", "fill", "background"),
           stroke=tint("action", "border", "background"))
    s.icon("mic", x + w - P(30), y + P(14), P(20), "action")


def level_bars(s, x, y, n=24):
    hs = [4, 9, 15, 7, 18, 12, 6, 16, 20, 11, 8, 18, 14, 6, 15, 10, 5, 12, 17, 8, 6, 4, 10, 7]
    for i in range(n):
        h = P(hs[i % len(hs)])
        s.rect(x + i * P(6), y - h / 2, P(3), h, 2, fill="attention")


def phone(s, x, y, title, sub, w=P(390), h=P(844), fill="background"):
    s.t(x + w / 2, y - P(40), title, "title", "text", "middle", size=P(22))
    s.t(x + w / 2, y - P(18), sub, "subtitle", "textMuted", "middle")
    s.rect(x, y, w, h, 36, fill=fill, stroke="#2a2e44", sw=2)
    s.t(x + P(28), y + P(34), "9:41", "row", "text")


def nav_back(s, x, y, label):
    s.icon("chevron-left", x - P(4), y - P(16), P(20), "action")
    s.t(x + P(18), y, label, "body", "action")


def agent_header(s, x, y, icon, name, sub):
    tile(s, x, y, icon, tappable=False, size=40, over="background")
    s.t(x + P(52), y + P(18), name, "title")
    s.t(x + P(52), y + P(36), sub, "subtitle")


# ---------- sheet 1: phone ----------

M = P(16)  # screen margin
CW = P(390) - 2 * M


def home(s, x, y):
    phone(s, x, y, "1 · Home", "Team als eigene Gruppe über den Projekten")
    L = x + M
    s.t(L, y + P(100), "Sessions", "display")
    # Team: grouped list of two tappable rows
    s.t(L, y + P(136), "Team", "label")
    gy = y + P(146)
    card(s, L, gy, CW, P(2 * 60))
    team = [("V", "Verity", "Assistant · mail, calendar", ("1 QUESTION", "neutral")),
            ("shield", "Quality", "Role · PRs and CI", ("BLOCKED", "attention"))]
    for i, (ic, name, sub, tg) in enumerate(team):
        ry = gy + i * P(60)
        if i:
            s.line(L + P(16), ry, L + CW - P(16), ry)
        tile(s, L + P(16), ry + P(14), ic)
        s.t(L + P(60), ry + P(28), name, "row")
        s.t(L + P(60), ry + P(46), sub, "subtitle")
        tag(s, L + CW - P(36), ry + P(20), tg[0], tg[1], "end")
        s.icon("chevron-right", L + CW - P(30), ry + P(22), P(16), "textFaint")
    # filters
    filter_chips(s, L, y + P(290), ["All", "For you", "Running", "Favorites"])
    # project card
    py = y + P(340)
    rows = [("Fix login", "From Quality · CI failed on PR #2031", "spin", "Working"),
            ("Renovate uuid v14", "From Quality · new session", "success", "Mergeable"),
            ("Contact form", "From Verity · your voice note", "neutral", "Idle")]
    card(s, L, py, CW, P(56 + 3 * 58))
    s.rect(L + P(16), py + P(12), P(32), P(32), 10, fill=tint("action", "fill"))
    s.t(L + P(32), py + P(34), "W", "row", "action", "middle")
    s.t(L + P(60), py + P(34), "website", "row")
    for j, (title, ctx, st, word) in enumerate(rows):
        ry = py + P(56) + j * P(58)
        s.line(L + P(16), ry, L + CW - P(16), ry)
        s.t(L + P(16), ry + P(24), title, "row")
        s.icon("corner", L + P(16), ry + P(31), P(13), "textFaint")
        s.t(L + P(34), ry + P(43), ctx, "subtitle")
        if st == "spin":
            spinner_word(s, L + CW - P(16), ry + P(24), word)
        else:
            dot_word(s, L + CW - P(16), ry + P(24), word, st, "end")
    # second project, collapsed
    py2 = py + P(56 + 3 * 58) + P(8)
    card(s, L, py2, CW, P(56))
    s.rect(L + P(16), py2 + P(12), P(32), P(32), 10, fill=tint("action", "fill"))
    s.t(L + P(32), py2 + P(34), "V", "row", "action", "middle")
    s.t(L + P(60), py2 + P(34), "org/verity", "row")
    s.t(L + CW - P(16), py2 + P(34), "3 sessions", "subtitle", None, "end")
    # capture bubble (QuickCaptureBubble: tonal action)
    bx, by = x + P(390) - P(44), y + P(844) - P(80)
    s.circle(bx, by, P(26), fill=tint("action", "fill", "background"), stroke=tint("action", "border", "background"))
    s.icon("mic", bx - P(10), by - P(10), P(20), "action")


def capture(s, x, y):
    phone(s, x, y, "2 · Aufnehmen", "Gleiche Capture-Karte, Ziel: Agent oder Projekt")
    s.rect(x + 2, y + P(60), P(390) - 4, P(200), 0, fill="#050609")  # scrim over home
    sy = y + P(210)
    s.rect(x + 2, sy, P(390) - 4, P(844 - 210) - 2, 16, fill="surface")
    s.rect(x + P(195) - P(18), sy + P(8), P(36), P(4), 2, fill="border")
    L = x + M
    s.t(L, sy + P(44), "Capture", "title")
    s.icon("x", x + P(390) - M - P(22), sy + P(28), P(22), "textMuted")
    s.circle(L + P(5), sy + P(72), P(4.5), fill="attention")
    s.t(L + P(16), sy + P(77), "0:12", "subtitle", "attention")
    level_bars(s, L + P(60), sy + P(72))
    text_field(s, L, sy + P(92), CW, "", h=104, value_rows=[
        "Check whether Jonas sent the offer", "documents, and add a task for the",
        "new contact form in website."])
    s.t(L, sy + P(226), "Send to", "label")
    filter_chips(s, L, sy + P(236), ["Verity", "Quality"], 0, "surface")
    s.t(L, sy + P(290), "Verity files it into the right project.", "subtitle")
    s.t(L, sy + P(330), "Or add as task to", "label")
    filter_chips(s, L, sy + P(340), ["website", "org/verity", "Other…"], -1, "surface")
    s.t(L, sy + P(394), "Plain task, like today.", "subtitle")
    button(s, L, sy + P(844 - 210 - 48 - 34), CW, "Send to Verity", "primary", over="surface")


def quality_chat(s, x, y):
    phone(s, x, y, "3 · Quality", "Eigener Chat: Briefing, Vorfälle, Rückfragen")
    L = x + M
    nav_back(s, L, y + P(72), "Sessions")
    agent_header(s, L, y + P(88), "shield", "Quality", "Role · PRs, CI and Actions in 6 projects")
    # briefing
    by = y + P(148)
    card(s, L, by, CW, P(64))
    s.t(L + P(16), by + P(24), "Briefing · 08:00", "label")
    s.t(L + P(16), by + P(48), "3 incidents · 2 delegated · 1 needs you", "bodySmall")
    # incident: needs you (sectioned card)
    iy = by + P(72)
    card(s, L, iy, CW, P(176))
    s.t(L + P(16), iy + P(28), "Release workflow on main", "row")
    s.t(L + P(16), iy + P(46), "org/verity · secret expired", "subtitle")
    tag(s, L + CW - P(16), iy + P(14), "NEEDS YOU", "attention", "end")
    s.line(L + P(16), iy + P(62), L + CW - P(16), iy + P(62))
    s.lines(L + P(16), iy + P(86), ["ASC_KEY_P8 expired. A session can't", "fix this; I re-run the workflow after."],
            "bodySmall", "textMuted")
    button(s, L + P(16), iy + P(124), P(150), "Renew secret", "primary", "compact")
    button(s, L + P(176), iy + P(124), P(150), "Start session", "secondary", "compact")
    # incident: delegated, working
    iy2 = iy + P(184)
    card(s, L, iy2, CW, P(140))
    s.t(L + P(16), iy2 + P(28), "CI failed · PR #2031", "row")
    s.t(L + P(16), iy2 + P(46), "org/verity · lint", "subtitle")
    spinner_word(s, L + CW - P(16), iy2 + P(28), "Repairing")
    s.line(L + P(16), iy2 + P(62), L + CW - P(16), iy2 + P(62))
    s.t(L + P(16), iy2 + P(86), "Delegated to “Fix login” · 07:52", "bodySmall", "textMuted")
    text_button(s, L + P(16), iy2 + P(120), "Open session")
    # incident: fixed
    iy3 = iy2 + P(148)
    card(s, L, iy3, CW, P(108))
    s.t(L + P(16), iy3 + P(28), "Renovate uuid v14", "row")
    s.t(L + P(16), iy3 + P(46), "Checks passed · review clean", "subtitle")
    tag(s, L + CW - P(16), iy3 + P(14), "FIXED", "success", "end")
    text_button(s, L + P(16), iy3 + P(88), "Squash & merge")
    composer(s, L, y + P(844 - 76), CW, "Message Quality")


def verity_chat(s, x, y):
    phone(s, x, y, "4 · Verity", "Assistentin: Mail, Kalender, stößt Projekte an")
    L = x + M
    nav_back(s, L, y + P(72), "Sessions")
    agent_header(s, L, y + P(88), "V", "Verity", "Assistant · mail, calendar, projects")
    # user bubble (surfaceAlt panel, right aligned)
    ux = L + CW * 0.22
    s.rect(ux, y + P(148), CW * 0.78, P(84), 16, fill="surfaceAlt", stroke="border")
    s.icon("mic", ux + P(12), y + P(158), P(14), "textMuted")
    s.t(ux + P(32), y + P(170), "Voice note · 0:12", "footnote")
    s.lines(ux + P(12), y + P(194), ["Did Jonas send the offer? Add a", "task for the contact form."], "bodySmall")
    s.t(L, y + P(262), "Done, both:", "body")
    # mail row card
    cy = y + P(276)
    card(s, L, cy, CW, P(60))
    tile(s, L + P(16), cy + P(14), "mail")
    s.t(L + P(60), cy + P(28), "Jonas Weber: Offer Q4", "row")
    s.t(L + P(60), cy + P(46), "PDF saved to Drive · Clients/Weber", "subtitle")
    s.icon("chevron-right", L + CW - P(30), cy + P(22), P(16), "textFaint")
    # task card
    cy2 = cy + P(68)
    card(s, L, cy2, CW, P(108))
    tile(s, L + P(16), cy2 + P(14), "check-square", tappable=False)
    s.t(L + P(60), cy2 + P(28), "Contact form with spam check", "row")
    s.t(L + P(60), cy2 + P(46), "Task in website · no session yet", "subtitle")
    button(s, L + P(60), cy2 + P(60), P(140), "Start session", "secondary", "compact")
    # approval card (sectioned)
    cy3 = cy2 + P(116)
    card(s, L, cy3, CW, P(170))
    s.t(L + P(16), cy3 + P(28), "Reply to Jonas", "row")
    s.t(L + P(16), cy3 + P(46), "Email draft · needs your approval", "subtitle")
    s.line(L + P(16), cy3 + P(62), L + CW - P(16), cy3 + P(62))
    s.lines(L + P(16), cy3 + P(86), ["“Thanks, received. Does Thursday", "10:00 work for a call?”"], "bodySmall",
            "textMuted")
    button(s, L + P(16), cy3 + P(120), P(150), "Send", "primary", "compact")
    button(s, L + P(176), cy3 + P(120), P(150), "Edit", "secondary", "compact")
    composer(s, L, y + P(844 - 76), CW, "Message Verity")


def sheet1():
    s = Svg(int(4 * P(390) + 5 * 60), int(P(844) + 200))
    for i, f in enumerate([home, capture, quality_chat, verity_chat]):
        f(s, 60 + i * (P(390) + 60), 130)
    s.save("agents-concept.svg")


# ---------- sheet 2: watch + delegation ----------

def watch(s, x, y, title, sub, w=P(200), h=P(244)):
    s.t(x + w / 2, y - P(40), title, "title", "text", "middle", size=P(20))
    s.t(x + w / 2, y - P(18), sub, "subtitle", "textMuted", "middle")
    s.rect(x, y, w, h, 52, fill="background", stroke="#2a2e44", sw=3)
    return w, h


def sheet2():
    s = Svg(2600, 1080)
    y = 140
    # A recording
    x = 60
    w, _ = watch(s, x, y, "A · Aufnahme", "Komplikation: startet sofort")
    s.circle(x + w / 2 - P(22), y + P(44), P(4.5), fill="attention")
    s.t(x + w / 2 - P(12), y + P(50), "0:07", "row", "attention")
    level_bars(s, x + P(28), y + P(116), 24)
    s.rect(x + w / 2 - P(28), y + P(160), P(56), P(56), 12, fill="surfaceAlt", stroke="border")
    s.icon("square", x + w / 2 - P(12), y + P(176), P(24), "text")
    # B picker
    x = 470
    w, _ = watch(s, x, y, "B · Send to", "Verity zuerst, dann Projekte")
    s.t(x + w / 2, y + P(34), "Send to", "row", "text", "middle")
    items = [("V", "Verity", True), ("shield", "Quality", True), ("W", "website", False), ("V", "org/verity", False)]
    for k, (ic, n, agent) in enumerate(items):
        iy = y + P(46) + k * P(46)
        s.rect(x + P(14), iy, w - P(28), P(40), 12, fill="surface", stroke="action" if k == 0 else "border")
        if agent:
            tile(s, x + P(22), iy + P(6), ic, size=28)
        else:
            s.rect(x + P(22), iy + P(6), P(28), P(28), 10, fill=tint("action", "fill"))
            s.t(x + P(36), iy + P(26), ic, "bodySmall", "action", "middle")
        s.t(x + P(58), iy + P(26), n, "bodySmall")
    # C confirmed
    x = 880
    w, _ = watch(s, x, y, "C · Sent", "Ohne Tippen nach 3 s an Verity")
    s.rect(x + w / 2 - P(28), y + P(48), P(56), P(56), 10, fill=tint("success", "fill", "background"))
    s.icon("check", x + w / 2 - P(14), y + P(62), P(28), "success")
    s.t(x + w / 2, y + P(136), "Sent to Verity", "row", "text", "middle")
    s.t(x + w / 2, y + P(156), "Takes it from here", "subtitle", "textMuted", "middle")
    s.t(x + w / 2, y + P(196), "Undo", "button", "action", "middle")

    # D delegation in the project session
    x, w = 1300, 1240
    s.t(x + w / 2, y - P(40), "D · Auftrag in der Projekt-Session", "title", "text", "middle", size=P(20))
    s.t(x + w / 2, y - P(18), "Absender, Ziel, Erledigt-Kriterium; Rückmeldung nur an Quality", "subtitle",
        "textMuted", "middle")
    s.rect(x, y, w, 860, 36, fill="background", stroke="#2a2e44", sw=2)
    L, CWd = x + P(24), w - P(48)
    s.t(L, y + P(40), "Fix login", "title")
    s.t(L, y + P(58), "website · agent/ed206cc2", "subtitle")
    cy = y + P(80)
    card(s, L, cy, CWd, P(190))
    tile(s, L + P(16), cy + P(14), "shield")
    s.t(L + P(60), cy + P(28), "Assignment from Quality · incident #12", "row")
    s.t(L + P(60), cy + P(46), "07:52 · Goal: checks pass on PR #2031", "subtitle")
    s.line(L + P(16), cy + P(62), L + CWd - P(16), cy + P(62))
    s.lines(L + P(16), cy + P(88), [
        "CI job “lint” fails: 3 errors in packages/server/src/audit-log.ts.",
        "Fix and push. I verify after the next run and report the result.",
        "Questions go to Quality, not to other sessions.",
    ], "body")
    text_button(s, L + P(16), cy + P(176), "Open incident")
    text_button(s, L + P(160), cy + P(176), "Decline")
    s.lines(L, cy + P(230), [
        "Fixed the three lint errors (unused import, two missing return types)",
        "and pushed. Checks are running.",
    ], "body")
    fy = cy + P(272)
    card(s, L, fy, CWd, P(52))
    s.icon("corner", L + P(16), fy + P(18), P(16), "textMuted")
    s.t(L + P(40), fy + P(31), "Reported to Quality: repaired, checks running", "bodySmall", "textMuted")
    s.save("agents-watch-delegation.svg")


# ---------- sheet 3: widget, Dynamic Island, follow-up questions ----------

ISLAND = "#000000"
WALL = "#161a2c"


def wallpaper(s, x, y, w, h, icons=True):
    s.rect(x + 3, y + 3, w - 6, h - 6, 34, fill=WALL)
    if icons:
        for r in range(2):
            for c in range(4):
                s.rect(x + P(28) + c * P(88), y + P(470) + r * P(96), P(62), P(62), 14, fill="#232842")


def island(s, x, y, w, h):
    s.rect(x + P(10), y + P(12), w - P(20), h, 30, fill=ISLAND)


def sheet3():
    W, H = P(390), P(700)
    s = Svg(int(5 * W + 6 * 50), int(H + 560))
    s.t(60, 70, "Verity ohne App: Widget, Dynamic Island, Rückfrage", "display", size=P(24))
    s.t(60, 108, "Nur die Assistentin. Aufnahme und Rückfragen als Live-Aktivität; die App bleibt zu.",
        "subtitle", size=P(14))
    y = 260
    xs = [60 + i * (W + 50) for i in range(5)]

    # A widget
    x = xs[0]
    phone(s, x, y, "A · Widget", "Ein Tipp startet die Aufnahme", W, H)
    wallpaper(s, x, y, W, H)
    s.rect(x + W / 2 - P(46), y + P(14), P(92), P(28), 14, fill=ISLAND)
    s.t(x + P(28), y + P(34), "9:41", "row", "text")
    wx, wy, ww = x + P(28), y + P(80), W - P(56)
    s.rect(wx, wy, ww, P(160), 20, fill="surface")
    tile(s, wx + P(16), wy + P(16), "V", tappable=False)
    s.t(wx + P(60), wy + P(30), "Verity", "row")
    s.t(wx + P(60), wy + P(48), "1 question for you", "subtitle")
    s.rect(wx + P(16), wy + P(68), ww - P(32), P(48), 12, fill=tint("action", "fill"), stroke=tint("action", "border"))
    s.icon("mic", wx + ww / 2 - P(52), wy + P(82), P(20), "actionLabel")
    s.t(wx + ww / 2 + P(12), wy + P(98), "Tell Verity", "button", "actionLabel", "middle")
    s.t(wx + P(16), wy + P(144), "Last: contact form → website", "footnote")

    # B recording
    x = xs[1]
    phone(s, x, y, "B · Aufnahme", "Expanded Island: Pegel, Zeit, Stopp", W, H)
    wallpaper(s, x, y, W, H)
    island(s, x, y, W, P(150))
    tile(s, x + P(26), y + P(30), "V", tappable=False, over="background")
    s.t(x + P(70), y + P(46), "Verity is listening", "row")
    s.t(x + P(70), y + P(64), "Goes straight to Verity", "subtitle")
    s.circle(x + W - P(74), y + P(42), P(4.5), fill="attention")
    s.t(x + W - P(28), y + P(48), "0:08", "row", "attention", "end")
    level_bars(s, x + P(28), y + P(116), 30)
    s.rect(x + W - P(72), y + P(96), P(40), P(40), 12, fill="surfaceAlt", stroke="border")
    s.icon("square", x + W - P(62), y + P(106), P(20), "text")
    s.t(x + W / 2, y + P(200), "Locked: same card on the Lock Screen", "footnote", None, "middle")

    # C compact while filing
    x = xs[2]
    phone(s, x, y, "C · Übergeben", "Compact Island, solange Verity arbeitet", W, H)
    wallpaper(s, x, y, W, H)
    s.rect(x + W / 2 - P(100), y + P(12), P(200), P(34), 17, fill=ISLAND)
    vmark(s, x + W / 2 - P(88), y + P(22), P(14))
    spinner_word(s, x + W / 2 + P(90), y + P(34), "Working")
    cy = y + P(80)
    s.rect(x + P(20), cy, W - P(40), P(130), 24, fill=ISLAND)
    s.t(x + P(36), cy + P(28), "Long press", "label")
    for k, txt in enumerate(["Task added to website", "Found Jonas’s email"]):
        s.icon("check", x + P(36), cy + P(42) + k * P(28), P(16), "success")
        s.t(x + P(60), cy + P(55) + k * P(28), txt, "bodySmall")
    s.t(x + P(36), cy + P(116), "Closes after one minute", "footnote")

    # D follow-up with choices
    x = xs[3]
    phone(s, x, y, "D · Rückfrage", "Antwort per Tipp, ohne App", W, H)
    wallpaper(s, x, y, W, H)
    island(s, x, y, W, P(176))
    tile(s, x + P(26), y + P(30), "V", tappable=False, over="background")
    s.t(x + P(70), y + P(46), "Verity asks", "row")
    s.t(x + P(70), y + P(64), "About your note from 9:38", "subtitle")
    s.lines(x + P(28), y + P(100), ["Call with Jonas:", "Thursday 10:00 or Friday 14:00?"], "body")
    bw = (W - P(56) - P(16)) / 3
    for k, (lab, ic) in enumerate([("Thu 10:00", None), ("Fri 14:00", None), ("Voice", "mic")]):
        button(s, x + P(28) + k * (bw + P(8)), y + P(140), bw, lab, "secondary", "compact", icon=ic,
               over="background")
    s.t(x + W / 2, y + P(268), "Arrives by push, even without a recording", "footnote", None, "middle")

    # E free text: notification with reply field
    x = xs[4]
    phone(s, x, y, "E · Freitext", "Mitteilung mit Antwortfeld", W, H)
    wallpaper(s, x, y, W, H, icons=False)
    s.t(x + W / 2, y + P(150), "9:41", "display", "text", "middle", size=P(64))
    ny = y + P(210)
    s.rect(x + P(16), ny, W - P(32), P(170), 20, fill="surface")
    tile(s, x + P(32), ny + P(14), "V", tappable=False, size=24)
    s.t(x + P(66), ny + P(31), "Verity", "subtitle", "textMuted")
    s.t(x + W - P(32), ny + P(31), "now", "footnote", None, "end")
    s.lines(x + P(32), ny + P(64), ["What subject should the", "reply to Jonas have?"], "body")
    text_field(s, x + P(32), ny + P(104), W - P(64), "Reply…")
    s.t(x + W / 2, ny + P(196), "Dictate with the keyboard mic", "footnote", None, "middle")

    # iPad strip
    iy = y + H + 120
    s.t(60, iy - 30, "iPad: keine Dynamic Island", "title", size=P(20))
    s.rect(60, iy, s.w - 120, P(96), 16, fill="surface", stroke="border")
    items = [("mic", "Widget / Control Center", "Opens the app straight into a recording to Verity"),
             ("user", "Siri", "“Tell Verity …”: no app, text only"),
             ("mail", "Follow-up questions", "Always a notification with reply field or buttons")]
    colw = (s.w - 120) / 3
    for k, (ic, t1, t2) in enumerate(items):
        bx = 60 + k * colw + P(16)
        tile(s, bx, iy + P(32), ic, tappable=False)
        s.t(bx + P(44), iy + P(44), t1, "row")
        s.t(bx + P(44), iy + P(62), t2, "subtitle")
    s.save("agents-verity-dynamic-island.svg")


# ---------- sheet 4: entry points + Dynamic Island states ----------



def vmark(s, x, y, h):
    """The colored V mark (website asset, 30 × 21 aspect)."""
    s.image(x, y, h * 30 / 21, h, VMARK)


def panel(s, x, y, w, h, title, sub):
    s.t(x, y - P(30), title, "title", "text", size=P(18))
    s.t(x, y - P(12), sub, "subtitle")
    s.rect(x, y, w, h, 24, fill=WALL, stroke="#2a2e44", sw=1.5)


def island_top(s, x, y, w):
    """Cropped iPhone top on which island states are drawn."""
    s.rect(x, y, w, P(150), 30, fill=WALL, stroke="#2a2e44", sw=1.5)


def sheet4():
    s = Svg(3300, 1760)
    s.t(60, 70, "Verity: Einstieg und Dynamic Island", "display", size=P(24))
    s.t(60, 108, "Was iOS erlaubt: Buttons und Toggles über App Intents. Kein Textfeld, keine Tastatur in "
        "Island oder Live-Aktivität.", "subtitle", size=P(14))

    # --- row 1: entry points ---
    y, w, h = 240, 720, 560
    # Control Center
    x = 60
    panel(s, x, y, w, h, "1 · Kontrollzentrum", "Graue Controls, weißes Symbol: V als kräftiges Custom-SF-Symbol")
    s.rect(x + 2, y + 2, w - 4, h - 4, 22, fill="#26282f")
    CC = "#45474f"
    for r in range(2):
        for c in range(2):
            cx, cy = x + P(40) + c * P(84), y + P(40) + r * P(84)
            s.circle(cx + P(32), cy + P(32), P(32), fill=CC)
    s.icon("x", x + P(60), y + P(60), P(24), "#8a8c94")
    cx, cy = x + P(220), y + P(40)
    s.circle(cx + P(32), cy + P(32), P(32), fill=CC)
    s.icon("vmark", cx + P(14), cy + P(14), P(36), "#ffffff")
    s.t(cx + P(32), cy + P(86), "Tell Verity", "footnote", "#ffffff", "middle")
    # 2x1 control with label
    cx, cy = x + P(40), y + P(220)
    s.rect(cx, cy, P(400), P(64), 32, fill=CC)
    s.icon("vmark", cx + P(18), cy + P(18), P(28), "#ffffff")
    s.t(cx + P(62), cy + P(28), "Tell Verity", "row", "#ffffff")
    s.t(cx + P(62), cy + P(46), "Voice note", "subtitle", "#c9cad0")
    s.t(x + P(24), y + h - P(26), "Auch als Action-Taste und unten auf dem Sperrbildschirm", "footnote", "#c9cad0")

    # Lock Screen
    x = 60 + (w + 60)
    panel(s, x, y, w, h, "2 · Sperrbildschirm", "Control unten + kleines Accessory-Widget")
    s.t(x + w / 2, y + P(110), "9:41", "display", "text", "middle", size=P(70))
    s.circle(x + w / 2, y + P(160), P(22), fill="#2a3152")
    s.icon("mic", x + w / 2 - P(10), y + P(150), P(20), "text")
    s.t(x + w / 2, y + P(200), "Accessory widget (circular)", "footnote", None, "middle")
    for k, ic in enumerate(["vmark", "mic"]):
        cx = x + P(60) if k == 0 else x + w - P(60)
        s.circle(cx, y + h - P(60), P(26), fill="#2a3152")
        if k == 0:
            s.icon("vmark", cx - P(12), y + h - P(72), P(24), "text")
        else:
            s.icon("square", cx - P(10), y + h - P(70), P(20), "textMuted")
    s.t(x + P(100), y + h - P(56), "← statt Taschenlampe", "footnote")

    # Home widget
    x = 60 + 2 * (w + 60)
    panel(s, x, y, w, h, "3 · Home-Widget", "Klein: ein Button, ganzes Widget tappbar")
    wx, wy, ws = x + P(40), y + P(40), P(158)
    s.rect(wx, wy, ws, ws, 22, fill="surface")
    vmark(s, wx + P(14), wy + P(14), P(20))
    s.t(wx + P(14), wy + P(64), "Verity", "row")
    s.t(wx + P(14), wy + P(82), "1 question", "subtitle")
    s.rect(wx + P(14), wy + P(98), ws - P(28), P(44), 12, fill=tint("action", "fill"), stroke=tint("action", "border"))
    s.icon("mic", wx + ws / 2 - P(10), wy + P(110), P(20), "actionLabel")
    s.t(wx + ws / 2, wy + ws + P(20), "Small", "footnote", None, "middle")
    # medium
    mx = wx + ws + P(24)
    mw = w - (mx - x) - P(40)
    s.rect(mx, wy, mw, ws, 22, fill="surface")
    vmark(s, mx + P(14), wy + P(14), P(20))
    s.t(mx + P(50), wy + P(30), "Verity", "row")
    s.t(mx + P(14), wy + P(64), "Asks: Thu 10:00 or Fri 14:00?", "bodySmall")
    bw = (mw - P(40)) / 2
    button(s, mx + P(14), wy + P(98), bw, "Thu 10:00", "secondary", "compact")
    button(s, mx + P(26) + bw, wy + P(98), bw, "Fri 14:00", "secondary", "compact")
    s.t(mx + mw / 2, wy + ws + P(20), "Medium: offene Frage direkt beantworten", "footnote", None, "middle")
    s.t(x + P(24), y + h - P(26), "Farbiges V-Mark erlaubt; Buttons = App Intents", "footnote")

    # Action button
    x = 60 + 3 * (w + 60)
    w4 = s.w - x - 60
    panel(s, x, y, w4, h, "4 · Action-Taste", "Gleiche Control, in Einstellungen gewählt")
    s.rect(x + P(24), y + P(40), w4 - P(48), P(56), 12, fill="surface", stroke="border")
    s.icon("vmark", x + P(40), y + P(56), P(24), "action")
    s.t(x + P(76), y + P(74), "Controls → Verity: Tell Verity", "bodySmall")
    s.lines(x + P(24), y + P(140), ["Drücken: Aufnahme startet,", "Island klappt auf.",
                                    "Nochmal drücken: Stopp."], "bodySmall", "textMuted")

    # --- row 2: island states ---
    y2 = y + h + 160
    s.t(60, y2 - 70, "Dynamic Island: Zustände während eines Gesprächs mit Verity", "title", size=P(20))
    tw = 500
    states = [
        ("A · Kompakt, Aufnahme", "Läuft im Hintergrund"),
        ("B · Aufgeklappt, Aufnahme", "Long-Press oder beim Start"),
        ("C · Kompakt, Verity arbeitet", "Spinner, kein Ton"),
        ("D · Rückfrage (Alert)", "iOS klappt kurz auf"),
        ("E · Antwort per Sprache", "Voice-Button aus D"),
        ("F · Minimal", "Wenn eine zweite Aktivität läuft"),
    ]
    for i, (t1, t2) in enumerate(states):
        x = 60 + i * (tw + 30)
        s.t(x, y2 - P(14), t1, "row", "text")
        s.t(x, y2 + P(4), t2, "subtitle")
        top = y2 + P(16)
        island_top(s, x, top, tw)
        if i in (0, 2):
            s.rect(x + tw / 2 - P(100), top + P(12), P(200), P(34), 17, fill=ISLAND)
            vmark(s, x + tw / 2 - P(90), top + P(21), P(16))
            if i == 0:
                s.circle(x + tw / 2 + P(42), top + P(29), P(4), fill="attention")
                s.t(x + tw / 2 + P(88), top + P(34), "0:08", "subtitle", "attention", "end")
            else:
                spinner_word(s, x + tw / 2 + P(90), top + P(34), "Working")
        elif i == 5:
            s.rect(x + tw / 2 - P(70), top + P(12), P(124), P(34), 17, fill=ISLAND)
            s.circle(x + tw / 2 + P(74), top + P(29), P(17), fill=ISLAND)
            vmark(s, x + tw / 2 + P(63), top + P(22), P(14))
            s.t(x + P(16), top + P(120), "Andere App links, Verity als Punkt rechts", "footnote")
        else:
            hh = {1: P(136), 3: P(176), 4: P(136)}[i]
            if i == 3:
                s.rect(x, top, tw, P(204), 30, fill=WALL, stroke="#2a2e44", sw=1.5)
            s.rect(x + P(8), top + P(10), tw - P(16), hh, 28, fill=ISLAND)
            vmark(s, x + P(24), top + P(26), P(18))
            if i == 1:
                s.t(x + P(56), top + P(40), "Verity is listening", "row")
                s.circle(x + tw - P(70), top + P(36), P(4), fill="attention")
                s.t(x + tw - P(24), top + P(41), "0:08", "row", "attention", "end")
                level_bars(s, x + P(26), top + P(100), 26)
                s.rect(x + tw - P(64), top + P(80), P(40), P(40), 12, fill="surfaceAlt", stroke="border")
                s.icon("square", x + tw - P(54), top + P(90), P(20), "text")
            elif i == 4:
                s.t(x + P(56), top + P(40), "Answering Verity", "row")
                s.t(x + P(56), top + P(58), "Re: Thu or Fri?", "subtitle")
                s.circle(x + tw - P(70), top + P(36), P(4), fill="attention")
                s.t(x + tw - P(24), top + P(41), "0:03", "row", "attention", "end")
                level_bars(s, x + P(26), top + P(104), 26)
                s.rect(x + tw - P(64), top + P(84), P(40), P(40), 12, fill="surfaceAlt", stroke="border")
                s.icon("square", x + tw - P(54), top + P(94), P(20), "text")
            else:
                s.t(x + P(56), top + P(40), "Verity asks", "row")
                s.t(x + tw - P(24), top + P(40), "Open", "button", "action", "end")
                s.lines(x + P(24), top + P(78), ["Call with Jonas:", "Thu 10:00 or Fri 14:00?"], "body")
                bw = (tw - P(48) - P(16)) / 3
                for k, (lab, ic) in enumerate([("Thu 10:00", None), ("Fri 14:00", None), ("Voice", "mic")]):
                    button(s, x + P(24) + k * (bw + P(8)), top + P(124), bw, lab, "secondary", "compact",
                           icon=ic, over="background")

    # --- constraints ---
    cy = y2 + P(330)
    s.t(60, cy, "Was geht – und was nicht", "title", size=P(20))
    rows = [
        ("check", "success", "Quick Replies als Buttons (die verity:choices-Labels, 2–3 Stück); Tipp führt Intent aus, App bleibt zu"),
        ("check", "success", "Rückfrage per Push: Live-Aktivität aktualisieren, mit Alert klappt die Island kurz auf"),
        ("check", "success", "Sperrbildschirm zeigt dieselbe Karte größer, mit denselben Buttons"),
        ("x", "attention", "Kein Textfeld, keine Tastatur in Island oder Live-Aktivität – Freitext nur per Mitteilung mit Antwortfeld"),
        ("x", "attention", "Control-Center-Symbol nur als einfarbiges Custom-SF-Symbol, kein farbiges Logo"),
        ("x", "textMuted", "Offen: Mikro-Start aus Island-Button im Hintergrund kann iOS verweigern – Fallback öffnet die App direkt in die Aufnahme"),
    ]
    for k, (ic, tone, txt) in enumerate(rows):
        ry = cy + P(24) + k * P(26)
        s.icon(ic, 60, ry, P(16), tone)
        s.t(60 + P(24), ry + P(13), txt, "bodySmall")
    s.save("agents-verity-island-states.svg")


if __name__ == "__main__":
    sheet1()
    sheet2()
    sheet3()
    sheet4()
