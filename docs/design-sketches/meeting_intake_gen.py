#!/usr/bin/env python3
"""Mockups for live meeting intake: calendar start list, running-meeting discovery,
assignment of unassigned meetings, notifications and calendar settings.

Reuses the components of agents_gen.py (design-system roles, type ramp, buttons, rows).
App UI copy is English like the app; the captions are German.

Run from the repository root: python3 -B docs/design-sketches/meeting_intake_gen.py
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import agents_gen as g  # noqa: E402
from agents_gen import (  # noqa: E402
    P, M, CW, Svg, button, card, dot_word, phone, tag, text_field, tile, tint,
)

g.ICONS.update({
    "video": '<polygon points="23 7 16 12 23 17 23 7"/>'
             '<rect x="1" y="5" width="15" height="14" rx="2" ry="2"/>',
    "chevron-down": '<polyline points="6 9 12 15 18 9"/>',
    "link": '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/>'
            '<path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
    "clock": '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
    "bell": '<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/>'
            '<path d="M13.73 21a2 2 0 0 1-3.46 0"/>',
    "trash": '<polyline points="3 6 5 6 21 6"/>'
             '<path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
    "inbox": '<polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/>'
             '<path d="M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
    "maximize": '<polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/>'
                '<line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/>',
})

GAP = 70
TOP = 150


def header(s, x, y, title):
    """Sheet-like meeting screen: chevron-down minimize, centered title."""
    s.icon("chevron-down", x + M, y + P(62), P(24), "action")
    s.t(x + P(195), y + P(80), title, "row", "text", "middle")


def section(s, x, y, label):
    s.t(x, y, label, "label")


def group(s, x, y, rows, row_h=60, over="background"):
    """Grouped list of rows: (title, subtitle, opts)."""
    card(s, x, y, CW, P(row_h * len(rows)))
    for i, (title, sub, o) in enumerate(rows):
        ry = y + i * P(row_h)
        if i:
            s.line(x + P(16), ry, x + CW - P(16), ry)
        tx = x + P(16)
        if o.get("icon"):
            tile(s, tx, ry + (P(row_h) - P(32)) / 2, o["icon"], o.get("tappable", True))
            tx += P(44)
        if sub:
            s.t(tx, ry + P(row_h / 2 - 2), title, "row", o.get("color"))
            s.t(tx, ry + P(row_h / 2 + 16), sub, "subtitle")
        else:
            s.t(tx, ry + P(row_h / 2 + 6), title, "row" if not o.get("action") else "button",
                "action" if o.get("action") else o.get("color"))
        right = x + CW - P(16)
        if o.get("selected"):
            s.icon("check", right - P(20), ry + P(row_h / 2 - 10), P(20), "action")
            right -= P(28)
        if o.get("chevron"):
            s.icon(o["chevron"], right - P(16), ry + P(row_h / 2 - 8), P(16), "textFaint")
            right -= P(22)
        if o.get("trailing"):
            s.t(right, ry + P(row_h / 2 + 5), o["trailing"], "body", "textMuted", "end")
        if o.get("tag"):
            tag(s, right, ry + P(row_h / 2 - 10), o["tag"][0], o["tag"][1], "end")
        if o.get("toggle") is not None:
            toggle(s, right - P(51), ry + P(row_h / 2 - 15.5), o["toggle"])
    return y + P(row_h * len(rows))


def toggle(s, x, y, on):
    s.rect(x, y, P(51), P(31), 15.5, fill="action" if on else "surfaceAlt",
           stroke=None if on else "border")
    s.circle(x + (P(35.5) if on else P(15.5)), y + P(15.5), P(13.5), fill="text")


def footnote(s, x, y, rows):
    return s.lines(x, y, rows, "footnote")


def caption(s, x, y, rows):
    for i, r in enumerate(rows):
        s.t(x, y + i * P(20), r, "bodySmall", "textMuted")


def setup_top(s, x, y, online=True):
    L = x + M
    header(s, x, y, "Live meeting")
    s.t(L, y + P(126), "Title", "label")
    text_field(s, L, y + P(136), CW, "Optional")
    section(s, L, y + P(212), "Meeting source")
    return group(s, L, y + P(222), [
        ("In person", "Records with this device's microphone", {"icon": "mic", "selected": not online}),
        ("Online meeting", "Joins the call and transcribes",
         {"icon": "video", "selected": online}),
    ], 64)


# ---------- sheet 1: start screen ----------

def start_upcoming(s, x, y):
    phone(s, x, y, "1 · Online-Meeting starten", "Termine aus dem Kalender, Link eingeklappt")
    L = x + M
    gy = setup_top(s, x, y) + P(28)
    section(s, L, gy, "From your calendar")
    gy = group(s, L, gy + P(10), [
        ("Weekly sync", "Started 6 min ago · Google Meet", {"selected": True}),
        ("Design review", "11:30 – 12:00 · Zoom", {}),
        ("Anna / Ben", "14:00 – 14:30 · Teams", {}),
    ], 64)
    gy = group(s, L, gy + P(12), [
        ("Enter link manually", None, {"action": True, "chevron": "chevron-down"}),
    ], 52)
    footnote(s, L, gy + P(24), ["Shows meetings with a link from 15 minutes ago",
                                "until tonight. Transcription continues while the",
                                "app is closed."])
    button(s, L, y + P(844 - 96), CW, "Join Weekly sync", "primary", over="background")


def start_manual(s, x, y):
    phone(s, x, y, "2 · Fallback: Link eingeben", "Kein passender Termin, Link aufgeklappt")
    L = x + M
    gy = setup_top(s, x, y) + P(28)
    section(s, L, gy, "From your calendar")
    card(s, L, gy + P(10), CW, P(64))
    s.icon("calendar", L + P(16), gy + P(32), P(20), "textMuted")
    s.t(L + P(48), gy + P(38), "No meetings with a link", "body", "textMuted")
    s.t(L + P(48), gy + P(56), "between 10:21 and tonight", "subtitle", "textFaint")
    gy += P(86)
    card(s, L, gy, CW, P(136))
    s.t(L + P(16), gy + P(32), "Enter link manually", "button", "action")
    s.icon("chevron-down", L + CW - P(32), gy + P(18), P(16), "textFaint")
    s.line(L + P(16), gy + P(52), L + CW - P(16), gy + P(52))
    s.t(L + P(16), gy + P(76), "Meeting link", "label")
    text_field(s, L + P(16), gy + P(84), CW - P(32), "https://meet.google.com/…", h=40)
    footnote(s, L, gy + P(162), ["Google Meet, Microsoft Teams or Zoom."])
    button(s, L, y + P(844 - 96), CW, "Start online meeting", "primary", over="background")


def start_pending(s, x, y):
    phone(s, x, y, "3 · Läuft schon ohne Projekt", "Verity ist automatisch beigetreten")
    L = x + M
    header(s, x, y, "Live meeting")
    cy = y + P(112)
    card(s, L, cy, CW, P(204))
    s.circle(L + P(20), cy + P(26), P(4), fill="success")
    s.t(L + P(32), cy + P(31), "Live · 12 min", "subtitle", "textMuted")
    tag(s, L + CW - P(16), cy + P(14), "NOT IN A PROJECT", "neutral", "end")
    s.t(L + P(16), cy + P(62), "Weekly sync", "row")
    s.t(L + P(16), cy + P(80), "Joined from calendar Work · 3 people", "subtitle")
    s.line(L + P(16), cy + P(98), L + CW - P(16), cy + P(98))
    s.lines(L + P(16), cy + P(120), ["Continue it in this session to see the", "transcript and Verity's help so far."],
            "bodySmall", "textMuted")
    button(s, L + P(16), cy + P(152), P(170), "Continue here", "primary", "compact")
    button(s, L + P(194), cy + P(152), CW - P(210), "Discard", "secondary", "compact")
    gy = cy + P(232)
    s.t(L, gy, "Or start a new one", "label")
    gy = group(s, L, gy + P(10), [
        ("In person", "Records with this device's microphone", {"icon": "mic"}),
        ("Online meeting", "Joins the call and transcribes", {"icon": "video"}),
    ], 64)
    footnote(s, L, gy + P(24), ["Unassigned meetings are deleted 7 days",
                                "after they end."])


def sheet_start():
    W = P(390)
    s = Svg(int(3 * W + 4 * GAP), int(P(844) + TOP + 150))
    for i, fn in enumerate([start_upcoming, start_manual, start_pending]):
        fn(s, GAP + i * (W + GAP), TOP)
    caption(s, GAP, TOP + P(844) + P(36), [
        "Online-Meeting: Termine von vor 15 Minuten bis heute Abend, Tippen wählt den Termin, ein Hauptknopf tritt bei.",
        "Das Link-Feld bleibt als Rückfall eingeklappt. Läuft schon ein Meeting ohne Projekt, kann es hier übernommen werden.",
    ])
    s.save("live-meeting-intake-start.svg")


# ---------- sheet 2: running meeting on app open ----------

def home_bg(s, x, y):
    L = x + M
    s.t(L, y + P(100), "Sessions", "display")
    g.filter_chips(s, L, y + P(124), ["All", "For you", "Running", "Favorites"])
    py = y + P(176)
    for name, rows in (("website", [("Contact form", "Idle"), ("Pricing page", "Idle")]),
                       ("org/verity", [("Fix login", "Mergeable")])):
        h = P(56 + 58 * len(rows))
        card(s, L, py, CW, h)
        s.rect(L + P(16), py + P(12), P(32), P(32), 10, fill=tint("action", "fill"))
        s.t(L + P(32), py + P(34), name[0].upper(), "row", "action", "middle")
        s.t(L + P(60), py + P(34), name, "row")
        for j, (title, word) in enumerate(rows):
            ry = py + P(56) + j * P(58)
            s.line(L + P(16), ry, L + CW - P(16), ry)
            s.t(L + P(16), ry + P(34), title, "row")
            dot_word(s, L + CW - P(16), ry + P(34), word,
                     "success" if word == "Mergeable" else "neutral", "end")
        py += h + P(12)


def overlay(s, x, y, title, status, project, assigned):
    """The floating active-meeting card (ActiveMeetingOverlay), now fed by the server."""
    w, h = P(236), P(150)
    s.rect(x + 4, y + 6, w, h, 16, fill="#04050a")
    s.rect(x, y, w, h, 16, fill="surfaceAlt", stroke="border")
    s.circle(x + P(18), y + P(22), P(4), fill="success")
    s.t(x + P(30), y + P(27), status, "footnote", "textMuted")
    s.icon("maximize", x + w - P(30), y + P(12), P(16), "action")
    s.t(x + P(14), y + P(52), title, "row")
    s.t(x + P(14), y + P(70), project, "footnote", "textMuted" if assigned else "textFaint")
    if assigned:
        button(s, x + P(14), y + P(92), P(100), "Open", "primary", "compact", over="surfaceAlt")
        button(s, x + P(122), y + P(92), P(100), "Stop", "secondary", "compact", over="surfaceAlt")
    else:
        button(s, x + P(14), y + P(92), P(100), "Assign", "primary", "compact", over="surfaceAlt")
        button(s, x + P(122), y + P(92), P(100), "Discard", "secondary", "compact", over="surfaceAlt")


def running_assigned(s, x, y):
    phone(s, x, y, "4 · App öffnen: Meeting läuft", "Server meldet das laufende Meeting")
    home_bg(s, x, y)
    overlay(s, x + P(390) - M - P(236), y + P(560), "Weekly sync", "Online · live 23 min",
            "website · Weekly sync", True)


def running_pending(s, x, y):
    phone(s, x, y, "5 · Meeting ohne Projekt", "Automatisch beigetreten, noch nicht zugeordnet")
    home_bg(s, x, y)
    overlay(s, x + P(390) - M - P(236), y + P(560), "Design review", "Online · live 4 min",
            "Not in a project yet", False)


def assign_sheet(s, x, y):
    phone(s, x, y, "6 · Zuordnen", "Projekt antippen, Meeting öffnet sich mit allem Bisherigen")
    s.rect(x + 2, y + P(60), P(390) - 4, P(180), 0, fill="#050609")
    sy = y + P(190)
    s.rect(x + 2, sy, P(390) - 4, P(844 - 190) - 2, 16, fill="surface")
    s.rect(x + P(195) - P(18), sy + P(8), P(36), P(4), 2, fill="border")
    L = x + M
    s.t(L, sy + P(48), "Assign meeting", "title")
    s.icon("x", x + P(390) - M - P(22), sy + P(30), P(22), "textMuted")
    s.t(L, sy + P(72), "Design review · live since 11:30 · 3 people", "subtitle")
    gy = sy + P(96)
    text_field(s, L, gy, CW, "Search projects", h=44)
    gy += P(44 + 30)
    s.t(L, gy, "Recent projects", "label")
    gy = group(s, L, gy + P(10), [
        ("website", "Last session today", {"chevron": "chevron-right"}),
        ("org/verity", "Last session yesterday", {"chevron": "chevron-right"}),
        ("Kunde Weber", "Last session Tuesday", {"chevron": "chevron-right"}),
        ("Kunde Lenz", "Last session 2 weeks ago", {"chevron": "chevron-right"}),
    ], 60, over="surface")
    footnote(s, L, gy + P(24), ["Tap a project to create a session there and open",
                                "the meeting with everything said so far."])
    s.icon("trash", x + P(195) - P(84), y + P(844 - 68), P(16), "attention")
    s.t(x + P(195) + P(10), y + P(844 - 56), "Discard meeting", "button", "attention", "middle")


def sheet_running():
    W = P(390)
    s = Svg(int(3 * W + 4 * GAP), int(P(844) + TOP + 150))
    for i, fn in enumerate([running_assigned, running_pending, assign_sheet]):
        fn(s, GAP + i * (W + GAP), TOP)
    caption(s, GAP, TOP + P(844) + P(36), [
        "Beim Öffnen fragt die App den Server nach laufenden Meetings. Die schwebende Karte erscheint auch, wenn das",
        "Meeting auf einem anderen Gerät oder automatisch gestartet wurde. Öffnen springt in den Meeting-Bildschirm mit allem bisher Gesagten.",
    ])
    s.save("live-meeting-intake-running.svg")


# ---------- sheet 3: notifications and settings ----------

def notification(s, x, y, w, title, rows, actions):
    h = P(84 + 20 * len(rows))
    s.rect(x, y, w, h, 20, fill="#1a1d2c")
    s.rect(x + P(14), y + P(14), P(24), P(24), 6, fill="surface")
    s.image(x + P(18), y + P(21), P(16), P(11), g.VMARK)
    s.t(x + P(48), y + P(32), "VERITY", "caption", "textMuted")
    s.t(x + w - P(14), y + P(32), "now", "caption", "textMuted", "end")
    s.t(x + P(14), y + P(60), title, "row")
    s.lines(x + P(14), y + P(80), rows, "bodySmall", "textMuted")
    ay = y + h + P(8)
    s.rect(x, ay, w, P(48 * len(actions)), 14, fill="#1a1d2c")
    for i, (label, destructive) in enumerate(actions):
        if i:
            s.line(x, ay + i * P(48), x + w, ay + i * P(48), stroke="#2c3044")
        s.t(x + P(16), ay + i * P(48) + P(30), label, "body", "attention" if destructive else "text")
    return ay + P(48 * len(actions))


def lock_screen(s, x, y):
    phone(s, x, y, "7 · Benachrichtigungen", "Vorwarnung und automatischer Beitritt", fill="#0a0c18")
    s.t(x + P(195), y + P(130), "10:25", "display", "text", "middle", size=P(64))
    s.t(x + P(195), y + P(160), "Friday, 31 October", "body", "textMuted", "middle")
    L, w = x + P(12), P(390 - 24)
    ny = notification(s, L, y + P(210), w, "Weekly sync starts in 5 min",
                      ["Join with Verity? You pick the project", "afterwards."], [("Join", False), ("Skip", False)])
    notification(s, L, ny + P(28), w, "Verity joined Design review",
                 ["Not in a project yet. Assign it to see", "the transcript and Verity's help."],
                 [("Open", False), ("Discard", True)])


def settings(s, x, y):
    phone(s, x, y, "8 · Meeting-Kalender", "Einstellungen › Google › Meeting calendars")
    L = x + M
    g.nav_back(s, L, y + P(72), "Google")
    s.t(L, y + P(118), "Meeting calendars", "display")
    gy = y + P(156)
    s.t(L, gy, "Work · you@company.example", "label")
    gy = group(s, L, gy + P(10), [
        ("Watch for meetings", "Ask 5 min before a meeting with a link", {"toggle": True}),
        ("Join automatically", "Without asking first", {"toggle": False}),
    ], 64)
    gy += P(28)
    s.t(L, gy, "Private", "label")
    gy = group(s, L, gy + P(10), [
        ("Watch for meetings", None, {"toggle": False}),
    ], 56)
    gy += P(28)
    s.t(L, gy, "Unassigned meetings", "label")
    gy = group(s, L, gy + P(10), [
        ("Keep for", None, {"trailing": "7 days", "chevron": "chevron-right"}),
    ], 52)
    footnote(s, L, gy + P(24), ["Meetings without a project are deleted after this",
                                "period. Only accepted events with a Meet, Teams",
                                "or Zoom link are considered."])


def sheet_notify():
    W = P(390)
    s = Svg(int(2 * W + 3 * GAP), int(P(844) + TOP + 150))
    lock_screen(s, GAP, TOP)
    settings(s, GAP + W + GAP, TOP)
    caption(s, GAP, TOP + P(844) + P(36), [
        "Standard: Vorwarnung mit Teilnehmen / Überspringen. Automatisch beitreten",
        "ist eine ausdrückliche Einstellung pro Kalender. Das Projekt wählst du immer danach.",
    ])
    s.save("live-meeting-intake-notify.svg")


if __name__ == "__main__":
    sheet_start()
    sheet_running()
    sheet_notify()
