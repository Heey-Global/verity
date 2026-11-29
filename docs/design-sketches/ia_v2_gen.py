#!/usr/bin/env python3
"""Mockups for the Verity IA v2 concept (For you, Work, Team, Knowledge).

Reuses the drawing helpers and design-system roles of agents_gen.py (dark theme,
tonal buttons, tags, dot-and-word status, Feather icons). App UI copy is English
like the app; the sheet captions are German.

Run from the repository root: python3 -B docs/design-sketches/ia_v2_gen.py
"""
import agents_gen as g
from agents_gen import (Svg, P, M, CW, tint, tile, button, tag, dot_word, spinner_word,
                        card, filter_chips, text_field, composer, phone)

g.ICONS.update({
    "inbox": '<polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/>'
             '<path d="M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
    "layers": '<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/>'
              '<polyline points="2 12 12 17 22 12"/>',
    "users": '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/>'
             '<path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
    "book": '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/>'
            '<path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>',
    "search": '<circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>',
    "git-pr": '<circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/>'
              '<path d="M13 6h3a2 2 0 0 1 2 2v7"/><line x1="6" y1="9" x2="6" y2="21"/>',
    "alert": '<path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>'
             '<line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>',
    "file-text": '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>'
                 '<polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/>'
                 '<line x1="16" y1="17" x2="8" y2="17"/>',
    "globe": '<circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/>'
             '<path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>',
    "message": '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
    "plus": '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
    "link": '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/>'
            '<path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
    "clock": '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
    "more": '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
})

PW, PH = P(390), P(844)


# ---------- shared pieces ----------

def chip(s, x, y, label, primary=True, over="surface"):
    """Inline one-tap answer (36 pt). Primary = tonal action, else surfaceAlt."""
    w = len(label) * P(7.6) + P(24)
    if primary:
        s.rect(x, y, w, P(36), 12, fill=tint("action", "fill", over), stroke=tint("action", "border", over))
        s.t(x + w / 2, y + P(23), label, "bodySmall", "actionLabel", "middle")
    else:
        s.rect(x, y, w, P(36), 12, fill="surfaceAlt", stroke="border")
        s.t(x + w / 2, y + P(23), label, "bodySmall", "text", "middle")
    return x + w + P(8)


def monogram(s, x, y, letter, size=32, over="surface"):
    s.rect(x, y, P(size), P(size), 10, fill=tint("text", "neutral", over))
    s.t(x + P(size) / 2, y + P(size) / 2 + P(5), letter, "row", "action", "middle")


def tab_bar(s, x, y, selected, badge=None):
    """Bottom tab bar: four rooms. Selected tab in action colour, others muted."""
    by = y + PH - P(84)
    s.rect(x + 2, by, PW - 4, P(84) - 2, 0, fill="surface")
    s.line(x + 2, by, x + PW - 2, by)
    tabs = [("inbox", "For you"), ("layers", "Work"), ("users", "Team"), ("book", "Knowledge")]
    cw = PW / 4
    for i, (ic, lab) in enumerate(tabs):
        cx = x + cw * i + cw / 2
        c = "action" if i == selected else "textFaint"
        s.icon(ic, cx - P(11), by + P(12), P(22), c)
        s.t(cx, by + P(50), lab, "caption", c, "middle")
        if badge and badge[0] == i:
            s.circle(cx + P(14), by + P(13), P(8), fill="attention")
            s.t(cx + P(14), by + P(17), str(badge[1]), "caption", "text", "middle")


def screen_title(s, x, y, title, right_icon=None):
    s.t(x + M, y + P(96), title, "display")
    if right_icon:
        tile(s, x + PW - M - P(32), y + P(70), right_icon, over="background")


def inbox_card(s, x, y, who, kind, title, ctx, message, actions, intent=None):
    """One item that needs the user: identity row, message, one-tap answers."""
    h = P(60) + P(22) * len(message) + (P(52) if actions else P(12))
    card(s, x, y, CW, h)
    if who in ("verity", "shield"):
        tile(s, x + P(16), y + P(14), "V" if who == "verity" else who, tappable=False)
    else:
        monogram(s, x + P(16), y + P(14), who)
    s.t(x + P(60), y + P(30), title, "row")
    s.t(x + P(60), y + P(48), ctx, "subtitle")
    if kind:
        tag(s, x + CW - P(16), y + P(20), kind[0], kind[1], "end")
    my = y + P(76)
    for i, line in enumerate(message):
        s.t(x + P(16), my + i * P(22), line, "body", "textMuted" if i else "text")
    if actions:
        ax = x + P(16)
        ay = my + P(22) * len(message) - P(6)
        for i, a in enumerate(actions):
            ax = chip(s, ax, ay, a, primary=(i == 0))
    return y + h + P(10)


# ---------- sheet 1: navigation skeleton ----------

def nav_tabs(s, x, y):
    phone(s, x, y, "A · Tab-Bar", "Vier Räume als Tabs, Badge auf „For you“")
    screen_title(s, x, y, "For you", "search")
    s.t(x + M, y + P(120), "5 items across 3 projects", "subtitle")
    cy = y + P(136)
    cy = inbox_card(s, x + M, cy, "W", ("QUESTION", "attention"), "Contact form", "website · 2 min",
                    ["Which validation library should I use?"], ["Zod", "Valibot", "Own answer"])
    cy = inbox_card(s, x + M, cy, "shield", ("BRIEFING", "neutral"), "Quality", "Team · 08:00",
                    ["2 PRs green, 1 CI failure delegated to", "website / Fix login."], ["Open"])
    cy = inbox_card(s, x + M, cy, "V", ("MERGE READY", "success"), "Renovate uuid v14", "org/verity · PR #2031",
                    ["Checks green, no conflicts."], ["Squash & merge", "Open PR"])
    tab_bar(s, x, y, 0, badge=(0, 5))


def nav_home(s, x, y):
    phone(s, x, y, "B · Eine Home-Seite", "Abschnitte statt Tabs: Team, Für dich, Projekte, Wissen")
    screen_title(s, x, y, "Sessions", "search")
    L = x + M
    # Team group
    s.t(L, y + P(130), "Team", "label")
    gy = y + P(140)
    card(s, L, gy, CW, P(120))
    team = [("V", "Verity", "Assistant · 1 question", ("1 QUESTION", "neutral")),
            ("shield", "Quality", "Role · briefing ready", ("BRIEFING", "neutral"))]
    for i, (ic, name, sub, tg) in enumerate(team):
        ry = gy + i * P(60)
        if i:
            s.line(L + P(16), ry, L + CW - P(16), ry)
        tile(s, L + P(16), ry + P(14), ic)
        s.t(L + P(60), ry + P(28), name, "row")
        s.t(L + P(60), ry + P(46), sub, "subtitle")
        tag(s, L + CW - P(36), ry + P(20), tg[0], tg[1], "end")
        s.icon("chevron-right", L + CW - P(30), ry + P(22), P(16), "textFaint")
    # For you strip
    s.t(L, y + P(290), "For you", "label")
    s.t(L + CW, y + P(290), "5", "label", "attention", "end")
    fy = y + P(300)
    card(s, L, fy, CW, P(120))
    items = [("W", "Contact form", "Which validation library?", "attention"),
             ("V", "Renovate uuid v14", "Merge ready · PR #2031", "success")]
    for i, (mg, t, sub, tone) in enumerate(items):
        ry = fy + i * P(60)
        if i:
            s.line(L + P(16), ry, L + CW - P(16), ry)
        monogram(s, L + P(16), ry + P(14), mg)
        s.t(L + P(60), ry + P(28), t, "row")
        s.t(L + P(60), ry + P(46), sub, "subtitle")
        s.circle(L + CW - P(24), ry + P(30), P(4), fill=tone)
    # Projects
    s.t(L, y + P(450), "Projects", "label")
    filter_chips(s, L, y + P(462), ["All", "Running", "Favorites"], 0)
    py = y + P(506)
    card(s, L, py, CW, P(56 + 2 * 58))
    monogram(s, L + P(16), py + P(12), "W")
    s.t(L + P(60), py + P(34), "website", "row")
    s.t(L + CW - P(16), py + P(34), "3 vulnerabilities", "subtitle", "attention", "end")
    rows = [("Fix login", "From Quality · CI failed on PR #2028", "spin", "Working"),
            ("Contact form", "From Verity · your voice note", "attention", "Needs you")]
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
    py2 = py + P(56 + 2 * 58) + P(8)
    card(s, L, py2, CW, P(56))
    monogram(s, L + P(16), py2 + P(12), "V")
    s.t(L + P(60), py2 + P(34), "org/verity", "row")
    s.t(L + CW - P(16), py2 + P(34), "● 1 ◉ 1 · 4 sessions", "subtitle", None, "end")
    # Knowledge entry
    ky = py2 + P(56) + P(24)
    s.t(L, ky, "Knowledge", "label")
    card(s, L, ky + P(10), CW, P(56))
    tile(s, L + P(16), ky + P(22), "book")
    s.t(L + P(60), ky + P(44), "6 decisions · 41 insights · 12 sources", "subtitle")
    s.icon("chevron-right", L + CW - P(30), ky + P(30), P(16), "textFaint")


def sheet_nav():
    s = Svg(int(2 * PW + 3 * 60), int(PH + 200))
    nav_tabs(s, 60, 130)
    nav_home(s, 60 + PW + 60, 130)
    s.save("ia-v2-navigation.svg")


# ---------- sheet 2: For you ----------

def for_you_inbox(s, x, y):
    phone(s, x, y, "1 · Inbox mit Karten", "Jede Karte: wer, was, Einzeiler, Antwort per Tap")
    screen_title(s, x, y, "For you", "search")
    s.t(x + M, y + P(120), "5 items · newest first", "subtitle")
    cy = y + P(136)
    cy = inbox_card(s, x + M, cy, "W", ("QUESTION", "attention"), "Contact form", "website · 2 min",
                    ["Which validation library should I use?"], ["Zod", "Valibot", "Own answer"])
    cy = inbox_card(s, x + M, cy, "V", ("PERMISSION", "attention"), "Egress for api.exa.ai", "org/verity · 5 min",
                    ["Session wants to reach api.exa.ai:443", "for a web search."], ["Allow", "Deny"])
    cy = inbox_card(s, x + M, cy, "V", ("MERGE READY", "success"), "Renovate uuid v14", "org/verity · PR #2031",
                    ["Checks green, no conflicts."], ["Squash & merge", "Open PR"])
    cy = inbox_card(s, x + M, cy, "shield", ("BRIEFING", "neutral"), "Quality", "Team · 08:00",
                    ["2 PRs green, 1 CI failure delegated."], ["Open"])
    tab_bar(s, x, y, 0, badge=(0, 5))


def for_you_filter(s, x, y):
    phone(s, x, y, "2 · Filter über Sessions", "Entwurf vom 28.10.: gleiche Zeilen, nur gefiltert")
    screen_title(s, x, y, "Sessions", "search")
    L = x + M
    filter_chips(s, L, y + P(116), ["All", "For you", "Running", "Favorites"], 1)
    s.t(L, y + P(172), "2 of 4 projects", "subtitle")
    py = y + P(184)
    card(s, L, py, CW, P(56 + 2 * 92))
    monogram(s, L + P(16), py + P(12), "W")
    s.t(L + P(60), py + P(34), "website", "row")
    s.t(L + CW - P(16), py + P(34), "3 vulnerabilities", "subtitle", "attention", "end")
    rows = [("Contact form", "Which validation library should I use?", ["Zod", "Valibot", "Own answer"]),
            ("Fix login", "Sandbox restarted during the turn.", ["Resume"])]
    for j, (title, msg, acts) in enumerate(rows):
        ry = py + P(56) + j * P(92)
        s.line(L + P(16), ry, L + CW - P(16), ry)
        s.t(L + P(16), ry + P(24), title, "row")
        dot_word(s, L + CW - P(16), ry + P(24), "Needs you", "attention", "end")
        s.t(L + P(16), ry + P(44), msg, "subtitle")
        ax = L + P(16)
        for i, a in enumerate(acts):
            ax = chip(s, ax, ry + P(52), a, primary=(i == 0))
    py2 = py + P(56 + 2 * 92) + P(8)
    card(s, L, py2, CW, P(56 + 92))
    monogram(s, L + P(16), py2 + P(12), "V")
    s.t(L + P(60), py2 + P(34), "org/verity", "row")
    ry = py2 + P(56)
    s.line(L + P(16), ry, L + CW - P(16), ry)
    s.t(L + P(16), ry + P(24), "Renovate uuid v14", "row")
    dot_word(s, L + CW - P(16), ry + P(24), "Merge ready", "success", "end")
    s.t(L + P(16), ry + P(44), "PR #2031 · checks green", "subtitle")
    chip(s, L + P(16), ry + P(52), "Squash & merge")
    py3 = py2 + P(56 + 92) + P(8)
    s.t(L + CW / 2, py3 + P(24), "2 more projects without items", "subtitle", "textFaint", "middle")
    s.t(L + CW / 2, py3 + P(60), "Role briefings have no row here:", "footnote", "textFaint", "middle")
    s.t(L + CW / 2, py3 + P(78), "they are not sessions of a project.", "footnote", "textFaint", "middle")
    tab_bar(s, x, y, 0)


def sheet_for_you():
    s = Svg(int(2 * PW + 3 * 60), int(PH + 200))
    for_you_inbox(s, 60, 130)
    for_you_filter(s, 60 + PW + 60, 130)
    s.save("ia-v2-for-you.svg")


# ---------- sheet 3: Work + Team ----------

def work(s, x, y):
    phone(s, x, y, "Work", "Projekte wie heute, Filter Läuft/Fertig, Attribution „From Quality“")
    screen_title(s, x, y, "Work", "plus")
    L = x + M
    filter_chips(s, L, y + P(116), ["All", "Running", "Done", "Favorites"], 0)
    py = y + P(166)
    card(s, L, py, CW, P(56 + 4 * 58))
    monogram(s, L + P(16), py + P(12), "W")
    s.t(L + P(60), py + P(34), "website", "row")
    s.t(L + CW - P(16), py + P(34), "3 vulnerabilities", "subtitle", "attention", "end")
    rows = [("★ Contact form", "From Verity · #1987 · 2 min", "attention", "Needs you"),
            ("Fix login", "From Quality · PR #2028 · CI red", "spin", "Working"),
            ("Renovate uuid v14", "From Quality · PR #2031", "success", "Merge ready"),
            ("Blog layout", "claude-fable-5-1 · 3 h", "neutral", "Idle")]
    for j, (title, ctx, st, word) in enumerate(rows):
        ry = py + P(56) + j * P(58)
        s.line(L + P(16), ry, L + CW - P(16), ry)
        s.t(L + P(16), ry + P(24), title, "row")
        s.t(L + P(16), ry + P(43), ctx, "subtitle")
        if st == "spin":
            spinner_word(s, L + CW - P(16), ry + P(24), word)
        else:
            dot_word(s, L + CW - P(16), ry + P(24), word, st, "end")
    py2 = py + P(56 + 4 * 58) + P(8)
    card(s, L, py2, CW, P(56 + 2 * 58))
    monogram(s, L + P(16), py2 + P(12), "V")
    s.t(L + P(60), py2 + P(34), "org/verity", "row")
    s.t(L + CW - P(16), py2 + P(34), "↗ :3000 · v4.74.0", "subtitle", None, "end")
    rows = [("Egress DNS answers", "fix/2184 · PR #2184 · 20 min", "success", "Done"),
            ("IA v2 concept", "sketch/inbox-layout · now", "spin", "Working")]
    for j, (title, ctx, st, word) in enumerate(rows):
        ry = py2 + P(56) + j * P(58)
        s.line(L + P(16), ry, L + CW - P(16), ry)
        s.t(L + P(16), ry + P(24), title, "row")
        s.t(L + P(16), ry + P(43), ctx, "subtitle")
        if st == "spin":
            spinner_word(s, L + CW - P(16), ry + P(24), word)
        else:
            dot_word(s, L + CW - P(16), ry + P(24), word, st, "end")
    py3 = py2 + P(56 + 2 * 58) + P(8)
    card(s, L, py3, CW, P(56))
    monogram(s, L + P(16), py3 + P(12), "D")
    s.t(L + P(60), py3 + P(34), "docs-site", "row")
    s.t(L + CW - P(16), py3 + P(34), "Sleeping · 2 sessions", "subtitle", None, "end")
    tab_bar(s, x, y, 1)


def team(s, x, y):
    phone(s, x, y, "Team", "Verity, Quality und spätere Rollen mit Mandat und Status")
    screen_title(s, x, y, "Team", "plus")
    L = x + M
    s.t(L, y + P(120), "Long-lived sessions in Verity Control", "subtitle")
    gy = y + P(140)
    card(s, L, gy, CW, P(3 * 76))
    rows = [("V", "Verity", "Assistant · mail, calendar", ("1 QUESTION", "attention"), "Working on your voice note"),
            ("shield", "Quality", "Role · PRs, CI, Renovate", ("BRIEFING", "neutral"), "1 incident delegated, 2 verified"),
            ("book", "Librarian", "Role · knowledge gardener (later)", ("OFF", "neutral"), "Would merge duplicate insights")]
    for i, (ic, name, sub, tg, last) in enumerate(rows):
        ry = gy + i * P(76)
        if i:
            s.line(L + P(16), ry, L + CW - P(16), ry)
        tile(s, L + P(16), ry + P(14), ic, tappable=(ic != "book"))
        s.t(L + P(60), ry + P(28), name, "row")
        s.t(L + P(60), ry + P(46), sub, "subtitle")
        s.t(L + P(60), ry + P(64), last, "footnote")
        tag(s, L + CW - P(16), ry + P(20), tg[0], tg[1], "end")
    # mandate card
    my = gy + P(3 * 76) + P(24)
    s.t(L, my, "Quality · mandate", "label")
    card(s, L, my + P(10), CW, P(170))
    lines = ["May: create tasks, hand off to project sessions,", "comment on PRs, start a session for Renovate.",
             "Needs you: merges, secrets, anything a session",
             "cannot fix.", "Budget: 2 h agent time per day · 06:00–20:00.",
             "Reports: daily briefing at 08:00, incidents at once."]
    s.lines(L + P(16), my + P(36), lines, "bodySmall", "textMuted")
    button(s, L, my + P(196), CW, "Edit mandate", "secondary", "small")
    tab_bar(s, x, y, 2)


def sheet_work_team():
    s = Svg(int(2 * PW + 3 * 60), int(PH + 200))
    work(s, 60, 130)
    team(s, 60 + PW + 60, 130)
    s.save("ia-v2-work-team.svg")


# ---------- sheet 4: Knowledge ----------

def knowledge_hub(s, x, y):
    phone(s, x, y, "Knowledge · Übersicht", "Lesen und Navigieren zuerst, Fragen gehen an Verity")
    screen_title(s, x, y, "Knowledge", "search")
    L = x + M
    filter_chips(s, L, y + P(116), ["org/verity", "website", "Global"], 0)
    text_field(s, L, y + P(164), CW, "Search decisions, insights, sources", 44)
    s.icon("search", L + CW - P(34), y + P(177), P(18), "textFaint")
    # sections
    sy = y + P(228)
    card(s, L, sy, CW, P(3 * 60))
    secs = [("check-square", "Decisions", "6 current · 1 superseded"),
            ("file-text", "Insights", "41 documents"),
            ("folder", "Sources", "12 documents · 9 meetings · Matrix")]
    for i, (ic, name, sub) in enumerate(secs):
        ry = sy + i * P(60)
        if i:
            s.line(L + P(16), ry, L + CW - P(16), ry)
        tile(s, L + P(16), ry + P(14), ic)
        s.t(L + P(60), ry + P(28), name, "row")
        s.t(L + P(60), ry + P(46), sub, "subtitle")
        if name == "Insights":
            tag(s, L + CW - P(36), ry + P(20), "2 CONFLICTS", "attention", "end")
        s.icon("chevron-right", L + CW - P(30), ry + P(22), P(16), "textFaint")
    # recent
    ry0 = sy + P(3 * 60) + P(28)
    s.t(L, ry0, "Recently changed", "label")
    card(s, L, ry0 + P(10), CW, P(4 * 54))
    recent = [("Egress firewall: one global switch", "Decision · 2 d · from session Egress DNS", "check-square"),
              ("Home screen information architecture", "Insight · 5 d · draft", "file-text"),
              ("Weekly sync 2026-10-30", "Meeting · 3 d · 2 decisions extracted", "mic"),
              ("Outline inspiration for knowledge", "Insight · 1 d", "file-text")]
    for i, (t, sub, ic) in enumerate(recent):
        yy = ry0 + P(10) + i * P(54)
        if i:
            s.line(L + P(16), yy, L + CW - P(16), yy)
        s.icon(ic, L + P(16), yy + P(17), P(16), "textMuted")
        s.t(L + P(44), yy + P(24), t, "bodySmall", "text")
        s.t(L + P(44), yy + P(42), sub, "footnote")
    composer(s, L, y + PH - P(84) - P(60), CW, "Ask Verity about this project…")
    tab_bar(s, x, y, 3)


def knowledge_doc(s, x, y):
    phone(s, x, y, "Knowledge · Entscheidung", "Status, Begründung, Quellen, Rückverweise, Session starten")
    L = x + M
    g.nav_back(s, L, y + P(74), "Decisions")
    tile(s, x + PW - M - P(32), y + P(58), "more", over="background")
    s.t(L, y + P(118), "Egress firewall: one global switch,", "title")
    s.t(L, y + P(144), "destination approvals per project", "title")
    tag(s, L, y + P(160), "CURRENT", "success")
    s.t(L + P(80), y + P(174), "2026-10-31 · confirmed in session", "footnote")
    by = y + P(200)
    card(s, L, by, CW, P(200))
    s.t(L + P(16), by + P(26), "Decision", "label")
    s.lines(L + P(16), by + P(48), ["The egress fence has one installation-wide switch.",
                                    "Allowed destinations are approved per project in",
                                    "the Sandbox settings, never per session."], "bodySmall", "text")
    s.t(L + P(16), by + P(126), "Rationale", "label")
    s.lines(L + P(16), by + P(148), ["Per-session prompts would repeat the same approval",
                                     "for every new worktree; the project is the trust unit."], "bodySmall", "textMuted")
    sy = by + P(200) + P(24)
    s.t(L, sy, "Sources", "label")
    card(s, L, sy + P(10), CW, P(2 * 54))
    srcs = [("Weekly sync 2026-10-30", "Meeting · 14:12 · quoted passage", "mic"),
            ("docs/pre-egress-security-contract.md", "Repository · main", "file-text")]
    for i, (t, sub, ic) in enumerate(srcs):
        yy = sy + P(10) + i * P(54)
        if i:
            s.line(L + P(16), yy, L + CW - P(16), yy)
        s.icon(ic, L + P(16), yy + P(17), P(16), "textMuted")
        s.t(L + P(44), yy + P(24), t, "bodySmall", "text")
        s.t(L + P(44), yy + P(42), sub, "footnote")
    ry = sy + P(10) + P(2 * 54) + P(24)
    s.t(L, ry, "Referenced by", "label")
    card(s, L, ry + P(10), CW, P(2 * 54))
    refs = [("Secret tools in the container", "Decision · current", "check-square"),
            ("OpenCode web search under the fence", "Decision · current", "check-square")]
    for i, (t, sub, ic) in enumerate(refs):
        yy = ry + P(10) + i * P(54)
        if i:
            s.line(L + P(16), yy, L + CW - P(16), yy)
        s.icon(ic, L + P(16), yy + P(17), P(16), "textMuted")
        s.t(L + P(44), yy + P(24), t, "bodySmall", "text")
        s.t(L + P(44), yy + P(42), sub, "footnote")
    button(s, L, y + PH - P(84) - P(64), CW, "Start a session from here", "primary", "large")
    tab_bar(s, x, y, 3)


def sheet_knowledge():
    s = Svg(int(2 * PW + 3 * 60), int(PH + 200))
    knowledge_hub(s, 60, 130)
    knowledge_doc(s, 60 + PW + 60, 130)
    s.save("ia-v2-knowledge.svg")


if __name__ == "__main__":
    sheet_nav()
    sheet_for_you()
    sheet_work_team()
    sheet_knowledge()
