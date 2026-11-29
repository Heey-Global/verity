"""Where the per-project QA role lives: three placement variants, two screens each.
A pinned role in the session list, B project tab, C health strip with sheet.
Reuses the agents_gen component set (design-system tokens). UI copy English, captions German.
Run: see README.md in this directory."""
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
from agents_gen import (P, M, CW, Svg, tint, tile, button, text_button, tag, dot_word,
                        spinner_word, card, filter_chips, composer, phone, nav_back)

W, H = P(390), P(844)

SESSIONS = [("Fix Renovate typecheck", "From QA · Renovate PR #2188", "spin", "Working"),
            ("Login flow rework", "Started by you", "neutral", "Idle"),
            ("Nightly e2e flake", "From QA · root cause", "spin", "Analyzing"),
            ("Contact form", "From Project agent", "success", "Mergeable")]


def chevron(s, L, ry):
    s.icon("chevron-right", L + CW - P(30), ry, P(16), "textFaint")


def session_rows(s, L, py, rows=SESSIONS):
    card(s, L, py, CW, P(len(rows) * 62))
    for j, (title, ctx, st, word) in enumerate(rows):
        ry = py + j * P(62)
        if j:
            s.line(L + P(16), ry, L + CW - P(16), ry)
        s.t(L + P(16), ry + P(26), title, "row")
        qa = ctx.startswith("From QA")
        s.icon("shield" if qa else "corner", L + P(16), ry + P(34), P(13), "actionLabel" if qa else "textFaint")
        s.t(L + P(34), ry + P(46), ctx, "subtitle", "actionLabel" if qa else None)
        if st == "spin":
            spinner_word(s, L + CW - P(16), ry + P(26), word)
        else:
            dot_word(s, L + CW - P(16), ry + P(26), word, st, "end")
    return py + P(len(rows) * 62)


def issue_compact(s, L, y, rows):
    card(s, L, y, CW, P(len(rows) * 58))
    for j, (title, sub, st, word) in enumerate(rows):
        ry = y + j * P(58)
        if j:
            s.line(L + P(16), ry, L + CW - P(16), ry)
        s.t(L + P(16), ry + P(25), title, "row")
        s.t(L + P(16), ry + P(44), sub, "subtitle")
        if st == "spin":
            spinner_word(s, L + CW - P(16), ry + P(25), word)
        elif st == "tag":
            tag(s, L + CW - P(16), ry + P(12), word, "attention", "end")
        else:
            dot_word(s, L + CW - P(16), ry + P(25), word, st, "end")
    return y + P(len(rows) * 58)


ISSUES = [("Vulnerable image parser", "Security · high · fix needs v4", "tag", "NEEDS YOU"),
          ("Renovate PR #2188 failed", "CI · typecheck · repair 1 of 2", "spin", "Repairing"),
          ("Nightly e2e on main", "3 failures in 7 days · flaky?", "spin", "Analyzing")]


def watch_line(s, L, y, over="surface"):
    """Monitoring health: when QA last checked and which sources it can read."""
    s.circle(L + P(4), y - P(4), P(4), fill="success")
    s.t(L + P(14), y, "Checked 08:12 · PRs, Actions, security", "footnote")


# ---------- A: pinned role in the session list ----------
def a_project(s, x, y):
    phone(s, x, y, "A1 · Projekt", "QA als angeheftete Rolle über den Sessions")
    L = x + M
    nav_back(s, L, y + P(72), "Projects")
    s.t(L, y + P(112), "website", "display")
    s.t(L, y + P(148), "Roles", "label")
    gy = y + P(158)
    card(s, L, gy, CW, P(150))
    tile(s, L + P(16), gy + P(16), "user")
    s.t(L + P(60), gy + P(30), "Project agent", "row")
    s.t(L + P(60), gy + P(49), "Plans work, starts sessions", "subtitle")
    chevron(s, L, gy + P(24))
    s.line(L + P(16), gy + P(64), L + CW - P(16), gy + P(64))
    ry = gy + P(64)
    tile(s, L + P(16), ry + P(16), "shield")
    s.t(L + P(60), ry + P(30), "QA", "row")
    s.t(L + P(60), ry + P(49), "3 open · 1 repair running", "subtitle")
    tag(s, L + CW - P(40), ry + P(22), "NEEDS YOU", "attention", "end")
    chevron(s, L, ry + P(24))
    watch_line(s, L + P(60), ry + P(74))
    filter_chips(s, L, y + P(326), ["All", "Running", "From QA", "Done"])
    s.t(L, y + P(386), "Sessions", "label")
    end = session_rows(s, L, y + P(396))
    s.t(L, end + P(28), "Role rows show state, not a last message.", "footnote")
    s.t(L, end + P(46), "Later roles (e.g. Release) join this group.", "footnote")


def a_role(s, x, y):
    phone(s, x, y, "A2 · QA-Rolle", "Eigene Seite: Vorgänge · Ablauf · Chat")
    L = x + M
    nav_back(s, L, y + P(72), "website")
    tile(s, L, y + P(88), "shield", tappable=False, size=40, over="background")
    s.t(L + P(52), y + P(106), "QA", "title")
    s.t(L + P(52), y + P(124), "Role in website · repair within mandate", "subtitle")
    watch_line(s, L, y + P(150))
    filter_chips(s, L, y + P(164), ["Issues · 3", "Flow", "Chat"], 0)
    iy = y + P(212)
    card(s, L, iy, CW, P(176))
    s.t(L + P(16), iy + P(28), "Vulnerable image parser", "row")
    s.t(L + P(16), iy + P(46), "Security · high · affects upload", "subtitle")
    tag(s, L + CW - P(16), iy + P(14), "NEEDS YOU", "attention", "end")
    s.line(L + P(16), iy + P(62), L + CW - P(16), iy + P(62))
    s.lines(L + P(16), iy + P(86), ["Fix needs a major update (v3 → v4);", "2 files use the changed API."],
            "bodySmall", "textMuted")
    button(s, L + P(16), iy + P(124), P(150), "Approve repair", "primary", "compact")
    button(s, L + P(176), iy + P(124), P(150), "Details", "secondary", "compact")
    issue_compact(s, L, iy + P(184), ISSUES[1:])
    card(s, L, iy + P(308), CW, P(52))
    s.icon("check", L + P(16), iy + P(324), P(18), "success")
    s.t(L + P(44), iy + P(340), "4 resolved this week", "bodySmall", "textMuted")
    chevron(s, L, iy + P(326))


# ---------- B: QA as a project tab ----------
def tabs(s, L, y, sel, labels=("Sessions", "QA", "Content")):
    w = CW / len(labels)
    s.rect(L, y, CW, P(40), 12, fill="surfaceAlt", stroke="border")
    for i, lab in enumerate(labels):
        tx = L + i * w
        if i == sel:
            s.rect(tx + P(3), y + P(3), w - P(6), P(34), 10, fill=tint("action", "fill", "surfaceAlt"),
                   stroke=tint("action", "border", "surfaceAlt"))
        s.t(tx + w / 2, y + P(26), lab, "bodySmall", "actionLabel" if i == sel else "textMuted", "middle")
        if lab == "QA":
            s.circle(tx + w / 2 + P(20), y + P(13), P(4), fill="attention")


def b_sessions(s, x, y):
    phone(s, x, y, "B1 · Projekt · Sessions", "QA als eigener Bereich des Projekts")
    L = x + M
    nav_back(s, L, y + P(72), "Projects")
    s.t(L, y + P(112), "website", "display")
    tabs(s, L, y + P(132), 0)
    s.t(L, y + P(206), "Sessions", "label")
    end = session_rows(s, L, y + P(216))
    s.t(L, end + P(28), "No QA row here: the tab dot shows", "footnote")
    s.t(L, end + P(46), "that QA needs attention.", "footnote")
    button(s, L, y + H - P(76), CW, "New session", "primary")


def b_qa(s, x, y):
    phone(s, x, y, "B2 · Projekt · QA", "Zustand, Vorgänge und Chat im Tab")
    L = x + M
    nav_back(s, L, y + P(72), "Projects")
    s.t(L, y + P(112), "website", "display")
    tabs(s, L, y + P(132), 1)
    hy = y + P(188)
    card(s, L, hy, CW, P(112))
    stats = [("PRs", "0 failing", "success"), ("CI", "1 repairing", "neutral"), ("Security", "1 high", "attention")]
    cw = (CW - P(32)) / 3
    for i, (k, v, tone) in enumerate(stats):
        cx = L + P(16) + i * cw
        s.t(cx, hy + P(28), k, "label")
        dot_word(s, cx, hy + P(54), v, tone)
    s.line(L + P(16), hy + P(72), L + CW - P(16), hy + P(72))
    watch_line(s, L + P(16), hy + P(96))
    s.t(L, hy + P(140), "Issues", "label")
    end = issue_compact(s, L, hy + P(150), ISSUES)
    text_button(s, L, end + P(36), "Flow & metrics")
    composer(s, L, y + H - P(76), CW, "Ask QA")
    s.t(L, y + H - P(92), "Composer opens the QA chat full screen.", "footnote")


# ---------- C: health strip with sheet ----------
def strip(s, L, y):
    card(s, L, y, CW, P(88))
    tile(s, L + P(16), y + P(16), "shield", size=28)
    s.t(L + P(54), y + P(35), "QA", "row")
    tag(s, L + CW - P(16), y + P(18), "1 NEEDS YOU", "attention", "end")
    stats = [("PRs ok", "success"), ("CI 1", "neutral"), ("Security 1", "attention")]
    sx = L + P(16)
    for lab, tone in stats:
        dot_word(s, sx, y + P(70), lab, tone)
        sx += len(lab) * P(7) + P(32)
    s.t(L + CW - P(16), y + P(70), "08:12", "footnote", None, "end")


def c_project(s, x, y):
    phone(s, x, y, "C1 · Projekt", "QA als Statusleiste im Projektkopf")
    L = x + M
    nav_back(s, L, y + P(72), "Projects")
    s.t(L, y + P(112), "website", "display")
    strip(s, L, y + P(132))
    filter_chips(s, L, y + P(240), ["All", "Running", "From QA", "Done"])
    s.t(L, y + P(300), "Sessions", "label")
    end = session_rows(s, L, y + P(310))
    s.t(L, end + P(28), "QA is ambient: always visible, never a", "footnote")
    s.t(L, end + P(46), "list item. Tap the strip for details.", "footnote")


def c_sheet(s, x, y):
    phone(s, x, y, "C2 · QA-Sheet", "Kurzüberblick, dann volle QA-Seite")
    L = x + M
    nav_back(s, L, y + P(72), "Projects")
    s.t(L, y + P(112), "website", "display")
    strip(s, L, y + P(132))
    s.add(f'<rect x="{x + 2}" y="{y + P(50)}" width="{W - 4}" height="{P(160)}" fill="#000000" fill-opacity="0.55"/>')
    sy = y + P(200)
    s.rect(x + 2, sy, W - 4, H - P(200) - 2, 16, fill="surface")
    s.rect(x + W / 2 - P(18), sy + P(8), P(36), P(4), 2, fill="border")
    tile(s, L, sy + P(28), "shield", tappable=False, size=32)
    s.t(L + P(44), sy + P(50), "QA", "title")
    s.icon("x", x + W - M - P(22), sy + P(32), P(22), "textMuted")
    watch_line(s, L, sy + P(88))
    iy = sy + P(104)
    end = issue_compact(s, L, iy, ISSUES)
    button(s, L, end + P(16), CW, "Approve image parser update", "primary", "compact")
    by = end + P(70)
    button(s, L, by, P(166), "Open QA", "secondary", "compact")
    button(s, L + P(176), by, CW - P(176), "Chat with QA", "secondary", "compact")
    s.t(L, by + P(70), "Full QA page as in A2 (Issues · Flow · Chat).", "footnote")


# ---------- A detailed: pinned role with the status line from C ----------
# Row states: (subtitle, right marker, sources, freshness)
ROW_STATES = {
    "needs": ("3 open · 1 repair running", ("tag", "NEEDS YOU"),
              [("PRs ok", "success"), ("CI 1", "neutral"), ("Security 1", "attention")], "08:12"),
    "repair": ("1 repair running", ("spin", "Repairing"),
               [("PRs 1", "neutral"), ("CI ok", "success"), ("Security ok", "success")], "08:12"),
    "clear": ("Nothing open", ("dot", "All clear", "success"),
              [("PRs ok", "success"), ("CI ok", "success"), ("Security ok", "success")], "08:12"),
    "gap": ("Can't read Actions since 06:40", ("tag", "CHECK ACCESS"),
            [("PRs ok", "success"), ("Actions ?", "attention"), ("Security ok", "success")], ""),
    "paused": ("Monitoring paused by you", ("dot", "Paused", "neutral"),
               [("Not checking", "neutral")], "since Mon"),
}


def qa_row(s, L, ry, state):
    sub, mark, sources, fresh = ROW_STATES[state]
    muted = state == "paused"
    tile(s, L + P(16), ry + P(16), "shield", tappable=not muted)
    s.t(L + P(60), ry + P(30), "QA", "row", "textMuted" if muted else None)
    s.t(L + P(60), ry + P(49), sub, "subtitle")
    if mark[0] == "tag":
        tag(s, L + CW - P(40), ry + P(16), mark[1], "attention", "end")
    elif mark[0] == "spin":
        spinner_word(s, L + CW - P(40), ry + P(30), mark[1])
    else:
        dot_word(s, L + CW - P(40), ry + P(30), mark[1], mark[2], "end")
    chevron(s, L, ry + P(24))
    sx = L + P(60)
    for lab, tone in sources:
        dot_word(s, sx, ry + P(78), lab, tone)
        sx += len(lab) * P(7) + P(26)
    s.t(L + CW - P(16), ry + P(78), fresh, "footnote", None, "end")
    return ry + P(96)


def ad_project(s, x, y):
    phone(s, x, y, "1 · Projekt", "Rollen oben, QA-Zeile mit Quellenstatus")
    L = x + M
    nav_back(s, L, y + P(72), "Projects")
    s.t(L, y + P(112), "website", "display")
    s.t(L, y + P(148), "Roles", "label")
    gy = y + P(158)
    card(s, L, gy, CW, P(64 + 96))
    tile(s, L + P(16), gy + P(16), "user")
    s.t(L + P(60), gy + P(30), "Project agent", "row")
    s.t(L + P(60), gy + P(49), "Plans work, starts sessions", "subtitle")
    chevron(s, L, gy + P(24))
    s.line(L + P(16), gy + P(64), L + CW - P(16), gy + P(64))
    qa_row(s, L, gy + P(64), "needs")
    filter_chips(s, L, y + P(338), ["All", "Running", "From QA · 2", "Done"])
    s.t(L, y + P(398), "Sessions", "label")
    end = session_rows(s, L, y + P(408))
    s.t(L, end + P(28), "Roles stay pinned and never scroll into", "footnote")
    s.t(L, end + P(46), "the session list; later roles join the group.", "footnote")


def ad_role(s, x, y):
    phone(s, x, y, "2 · QA-Seite", "Gleiche Statusleiste, Quellen antippbar")
    L = x + M
    nav_back(s, L, y + P(72), "website")
    tile(s, L, y + P(88), "shield", tappable=False, size=40, over="background")
    s.t(L + P(52), y + P(106), "QA", "title")
    s.t(L + P(52), y + P(124), "Role in website · repair within mandate", "subtitle")
    hy = y + P(144)
    card(s, L, hy, CW, P(104))
    stats = [("PRs", "0 failing", "success"), ("CI", "1 repairing", "neutral"), ("Security", "1 high", "attention")]
    cw = (CW - P(32)) / 3
    for i, (k, v, tone) in enumerate(stats):
        cx = L + P(16) + i * cw
        s.t(cx, hy + P(26), k, "label")
        dot_word(s, cx, hy + P(50), v, tone)
    s.line(L + P(16), hy + P(66), L + CW - P(16), hy + P(66))
    watch_line(s, L + P(16), hy + P(90))
    filter_chips(s, L, hy + P(116), ["Issues · 3", "Flow", "Chat"], 0)
    iy = hy + P(164)
    card(s, L, iy, CW, P(176))
    s.t(L + P(16), iy + P(28), "Vulnerable image parser", "row")
    s.t(L + P(16), iy + P(46), "Security · high · affects upload", "subtitle")
    tag(s, L + CW - P(16), iy + P(14), "NEEDS YOU", "attention", "end")
    s.line(L + P(16), iy + P(62), L + CW - P(16), iy + P(62))
    s.lines(L + P(16), iy + P(86), ["Fix needs a major update (v3 → v4);", "2 files use the changed API."],
            "bodySmall", "textMuted")
    button(s, L + P(16), iy + P(124), P(150), "Approve repair", "primary", "compact")
    button(s, L + P(176), iy + P(124), P(150), "Details", "secondary", "compact")
    end = issue_compact(s, L, iy + P(184), ISSUES[1:])
    card(s, L, end + P(8), CW, P(52))
    s.icon("check", L + P(16), end + P(24), P(18), "success")
    s.t(L + P(44), end + P(40), "4 resolved this week", "bodySmall", "textMuted")
    chevron(s, L, end + P(26))


def ad_states(s, x, y):
    phone(s, x, y, "3 · Zustände der QA-Zeile", "Grün nur mit frischer, vollständiger Prüfung")
    L = x + M
    s.t(L, y + P(96), "QA row states", "title")
    yy = y + P(116)
    for state, label in [("needs", "Decision pending"), ("repair", "Working, nothing for you"),
                         ("clear", "All sources fresh and green"), ("gap", "Source unreadable: no green"),
                         ("paused", "Paused: no claims about state")]:
        s.t(L, yy + P(14), label, "label")
        card(s, L, yy + P(22), CW, P(96))
        qa_row(s, L, yy + P(22), state)
        yy += P(130)
    s.t(L, yy + P(10), "Not enabled: the Roles group shows", "footnote")
    s.t(L, yy + P(28), "“Set up QA” instead of a status row.", "footnote")


for name, fs in [("qa-placement-a.svg", [a_project, a_role]),
                 ("qa-placement-b.svg", [b_sessions, b_qa]),
                 ("qa-placement-c.svg", [c_project, c_sheet])]:
    s = Svg(int(2 * W + 3 * 60), int(H + 200))
    for i, f in enumerate(fs):
        f(s, 60 + i * (W + 60), 130)
    s.save(name)

s = Svg(int(3 * W + 4 * 60), int(H + 200))
for i, f in enumerate([ad_project, ad_role, ad_states]):
    f(s, 60 + i * (W + 60), 130)
s.save("qa-placement-a-detail.svg")
