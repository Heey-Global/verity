#!/usr/bin/env python3
"""Mockups: one floating Verity button replaces task capture on Home.

Two sheets:
  assistant-capture-flow.svg      Home, listening, and the three outcomes
                                  (to-do, job, follow-up question)
  assistant-capture-new-client.svg  "Set up a project for a new client"

Reuses the components and design-system roles of agents_gen.py. App copy is
English like the app; the spoken notes are German, as the user speaks them.

Run from the repository root: python3 -B docs/design-sketches/assistant_capture_gen.py
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from agents_gen import (  # noqa: E402
    C, ICONS, P, S, VMARK, Svg, button, card, dot_word, level_bars, phone, spinner_word, tag,
    text_button, tile, tint,
)

M = P(16)
W, H = P(390), P(844)
CW = W - 2 * M

DEFS = (
    '<defs><linearGradient id="edge" x1="0" y1="0" x2="1" y2="1">'
    f'<stop offset="0" stop-color="{C["signature"]}"/><stop offset="1" stop-color="{C["action"]}"/>'
    '</linearGradient>'
    '<radialGradient id="halo"><stop offset="0" stop-color="#ff18b7" stop-opacity=".28"/>'
    '<stop offset="1" stop-color="#ff18b7" stop-opacity="0"/></radialGradient>'
    '<filter id="lift" x="-20%" y="-20%" width="140%" height="140%">'
    '<feGaussianBlur stdDeviation="18"/></filter></defs>'
)

ICONS_EXTRA = {
    "keyboard": '<rect x="2" y="6" width="20" height="12" rx="2"/><line x1="6" y1="10" x2="6" y2="10"/>'
                '<line x1="10" y1="10" x2="10" y2="10"/><line x1="14" y1="10" x2="14" y2="10"/>'
                '<line x1="18" y1="10" x2="18" y2="10"/><line x1="8" y1="14" x2="16" y2="14"/>',
    "home": '<path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    "file": '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>'
            '<polyline points="14 2 14 8 20 8"/>',
    "globe": '<circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/>'
             '<path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>',
    "plus": '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
    "rotate": '<polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-8.36L1 10"/>',
}


ICONS.update(ICONS_EXTRA)


def icon(s, name, x, y, size, color):
    s.icon(name, x, y, size, color)


def vmark(s, cx, cy, h):
    w = h * 30 / 21
    s.image(cx - w / 2, cy - h / 2, w, h, VMARK)


def tabbar(s, x, y):
    ty = y + H - P(84)
    s.add(f'<path d="M{x + 2} {ty} H{x + W - 2} V{y + H - P(36)} Q{x + W - 2} {y + H - 2} {x + W - P(36)} {y + H - 2} '
          f'H{x + P(36)} Q{x + 2} {y + H - 2} {x + 2} {y + H - P(36)} Z" fill="{C["surface"]}"/>')
    s.line(x + 2, ty, x + W - 2, ty)
    for i, (ic, lab) in enumerate([("home", "Home"), ("folder", "Projects")]):
        cx = x + W * (0.28 + 0.44 * i)
        tone = "action" if i == 0 else "textFaint"
        icon(s, ic, cx - P(11), ty + P(10), P(22), tone)
        s.t(cx, ty + P(46), lab, "caption", tone, "middle", size=P(11))
    s.rect(x + W / 2 - P(67), y + H - P(14), P(134), P(5), 3, fill="text")


def scrim(s, x, y, opacity=0.62):
    s.add(f'<rect x="{x + 2}" y="{y + 2}" width="{W - 4}" height="{H - 4}" rx="{36 * S}" '
          f'fill="#020306" fill-opacity="{opacity}"/>')


def floating_panel(s, x, y, w, h, edge=True):
    """Floating surface: lifted shadow, surface fill, presence edge."""
    s.add(f'<rect x="{x}" y="{y + P(8)}" width="{w}" height="{h}" rx="{24 * S}" fill="#000" '
          f'fill-opacity=".7" filter="url(#lift)"/>')
    s.add(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{24 * S}" fill="{C["surface"]}" '
          f'stroke="{"url(#edge)" if edge else C["border"]}" stroke-width="{1.5 * S}"/>')


def fab(s, cx, cy, state="idle", r=P(28)):
    """The floating Verity button and its states."""
    s.add(f'<circle cx="{cx}" cy="{cy + P(6)}" r="{r}" fill="#000" fill-opacity=".7" filter="url(#lift)"/>')
    s.add(f'<circle cx="{cx}" cy="{cy}" r="{r * 1.9}" fill="url(#halo)"/>')
    s.add(f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="{C["surfaceAlt"]}" stroke="url(#edge)" '
          f'stroke-width="{1.5 * S}"/>')
    if state == "listening":
        s.circle(cx, cy, r - P(4), fill=tint("attention", "fill", "surfaceAlt"))
        level_bars(s, cx - P(15), cy, n=6)
        return
    vmark(s, cx, cy, r * 0.62)
    if state == "working":
        rr = r + P(5)
        s.add(f'<path d="M{cx} {cy - rr} A{rr} {rr} 0 0 1 {cx + rr} {cy}" fill="none" '
              f'stroke="{C["action"]}" stroke-width="{2.5 * S}" stroke-linecap="round"/>')
    if state == "question":
        bx, by = cx + r * 0.72, cy - r * 0.72
        s.circle(bx, by, P(10), fill="attention", stroke="background", sw=2)
        s.t(bx, by + P(4.5), "1", "footnote", "#ffffff", "middle", size=P(12))


def verity_header(s, x, y, summary):
    L = x + M
    s.add(f'<circle cx="{L + P(24)}" cy="{y + P(24)}" r="{P(34)}" fill="url(#halo)"/>')
    s.circle(L + P(24), y + P(24), P(24), fill=tint("signature", "neutral", "background"),
             stroke=tint("signature", "border", "background"))
    vmark(s, L + P(24), y + P(24), P(16))
    s.t(L + P(60), y + P(20), "Verity", "title")
    s.t(L + P(60), y + P(40), summary, "subtitle")
    s.icon("chevron-right", L + CW - P(20), y + P(14), P(20), "textMuted")


def section(s, x, y, label):
    s.t(x + M, y, label, "label")


def decision_card(s, x, y):
    L = x + M
    card(s, L, y, CW, P(150))
    s.t(L + P(16), y + P(24), "Website · Lead", "footnote", "textMuted")
    s.t(L + P(16), y + P(48), "Move the launch to Thursday?", "row")
    s.t(L + P(16), y + P(70), "One more day for the mobile review.", "subtitle")
    button(s, L + P(16), y + P(90), P(158), "Thursday", "primary", "compact")
    button(s, L + P(184), y + P(90), P(158), "Keep Monday", "primary", "compact")


def update_row(s, x, y, ic, tone, ctx, title, sub, right=None):
    L = x + M
    s.line(L, y, L + CW, y)
    icon(s, ic, L + P(4), y + P(18), P(22), tone)
    s.t(L + P(44), y + P(22), ctx, "footnote", "textMuted")
    s.t(L + P(44), y + P(42), title, "row")
    s.t(L + P(44), y + P(61), sub, "subtitle")
    if right == "spin":
        spinner_word(s, L + CW, y + P(42), "Working")
    elif right:
        s.t(L + CW, y + P(42), right, "button", "action", "end")
    return y + P(76)


def home_base(s, x, y, summary, updates, fab_state="idle", needs=True):
    verity_header(s, x, y + P(62), summary)
    yy = y + P(140)
    if needs:
        section(s, x, yy, "Needs you · 1")
        decision_card(s, x, yy + P(12))
        yy += P(184)
    section(s, x, yy, f"Updates · {len(updates)}")
    ry = yy + P(12)
    for u in updates:
        ry = update_row(s, x, ry, *u)
    tabbar(s, x, y)
    fab(s, x + W - P(48), y + H - P(84) - P(44), fab_state)


UPD = [
    ("check", "success", "Website · Quality", "Login fix verified", "All checks passed.", None),
    ("file", "textMuted", "Studio · Lead", "Meeting follow-up drafted", "Ready for you to review.", "Review"),
]


def mini_header(s, x, y, title, right=None, right_tone="textMuted"):
    s.circle(x + P(14), y + P(14), P(14), fill=tint("signature", "neutral", "surface"),
             stroke=tint("signature", "border", "surface"))
    vmark(s, x + P(14), y + P(14), P(9))
    s.t(x + P(38), y + P(19), title, "row")
    if right:
        s.t(x + CW - P(32), y + P(19), right, "subtitle", right_tone, "end")


# ---------- sheet 1: the flow ----------

def p_home(s, x, y):
    phone(s, x, y, "1 · Home: ein Eingang", "Kein Mikrofon im Kopf – nur der schwebende Verity-Knopf")
    home_base(s, x, y, "1 question · login fix checked", UPD)
    # callout
    cx, cy = x + W - P(48), y + H - P(128)
    s.add(f'<path d="M{cx - P(40)} {cy - P(10)} Q{cx - P(120)} {cy - P(40)} {cx - P(150)} {cy - P(70)}" '
          f'fill="none" stroke="{C["textFaint"]}" stroke-width="{S}" stroke-dasharray="4 4"/>')
    s.t(cx - P(160), cy - P(78), "Tap: Verity listens", "footnote", "textMuted", "end")
    s.t(cx - P(160), cy - P(62), "Hold: type instead", "footnote", "textMuted", "end")


def p_listen(s, x, y):
    phone(s, x, y, "2 · Verity hört zu", "Schwebt über Home – der Knopf wird zum Panel")
    home_base(s, x, y, "1 question · login fix checked", UPD)
    scrim(s, x, y)
    px, py, pw, ph = x + P(8), y + H - P(372), W - P(16), P(358)
    floating_panel(s, px, py, pw, ph)
    L = px + P(16)
    mini_header(s, L, py + P(16), "Listening")
    s.circle(L + CW - P(52), py + P(29), P(4.5), fill="attention")
    s.t(L + CW - P(16), py + P(35), "0:09", "subtitle", "attention", "end")
    level_bars(s, L, py + P(68))
    s.lines(L, py + P(108), ["Nimm noch auf: das Kontaktformular", "auf der Website braucht einen Spam-",
                              "schutz. Nicht dringend."], "body")
    s.t(L, py + P(196), "Verity decides: to-do, job or question.", "footnote")
    s.line(L, py + P(214), L + CW - P(16), py + P(214))
    tag(s, L, py + P(228), "ABOUT: ANY PROJECT", "neutral")
    s.t(L, py + P(268), "In a project, that project is preset here.", "footnote")
    button(s, L, py + P(290), P(140), "Type instead", "secondary", "large")
    button(s, L + P(152), py + P(290), CW - P(168), "Done", "primary", "large")
    s.circle(x + W - P(48), y + H - P(84) - P(44), 0)


def p_todo(s, x, y):
    phone(s, x, y, "3a · Ergebnis: To-do", "Kurze Bestätigung, Ein-Tipp-Korrektur, verschwindet")
    home_base(s, x, y, "1 question · login fix checked", UPD)
    px, py, pw, ph = x + P(8), y + H - P(84) - P(96) - P(150), W - P(16), P(140)
    floating_panel(s, px, py, pw, ph)
    L = px + P(16)
    mini_header(s, L, py + P(16), "Saved as to-do", "Website", "textMuted")
    s.icon("check-square", L, py + P(56), P(18), "success")
    s.t(L + P(28), py + P(70), "Spam protection for contact form", "bodySmall")
    s.t(L + P(28), py + P(90), "No deadline · not started", "footnote")
    text_button(s, L, py + P(124), "Undo")
    text_button(s, L + P(78), py + P(124), "Start now instead")
    text_button(s, L + P(252), py + P(124), "Move")


def p_job(s, x, y):
    phone(s, x, y, "3b · Ergebnis: Auftrag", "Verity legt los; Freigaben schweben, bis du entscheidest")
    home_base(s, x, y, "Working on 1 job", UPD, fab_state="working")
    px, py, pw, ph = x + P(8), y + H - P(84) - P(96) - P(300), W - P(16), P(290)
    floating_panel(s, px, py, pw, ph)
    L = px + P(16)
    mini_header(s, L, py + P(16), "On it")
    spinner_word(s, L + CW - P(16), py + P(35), "1 step left")
    s.t(L, py + P(64), "„Termin mit Jonas nächste Woche, Einladung", "footnote")
    s.t(L, py + P(80), "schicken.“", "footnote")
    for k, (done, txt) in enumerate([(True, "Checked both calendars"), (True, "Thu 10:00–10:30 is free"),
                                      (False, "Send invite – needs you")]):
        ry = py + P(110) + k * P(24)
        if done:
            s.icon("check", L, ry - P(13), P(16), "success")
        else:
            s.circle(L + P(8), ry - P(5), P(5), fill="attention")
        s.t(L + P(26), ry, txt, "bodySmall", "text" if not done else "textMuted")
    s.line(L, py + P(176), L + CW - P(16), py + P(176))
    s.t(L, py + P(200), "Invite Jonas Weber", "row")
    s.t(L, py + P(220), "Thu 12 Nov · 10:00 · Google Meet", "subtitle")
    button(s, L, py + P(234), P(160), "Send invite", "primary", "compact")
    button(s, L + P(170), py + P(234), CW - P(186), "Other time", "secondary", "compact")


def p_question(s, x, y):
    phone(s, x, y, "3c · Ergebnis: Rückfrage", "Antwort per Tipp oder Stimme – sonst wartet sie in Home")
    home_base(s, x, y, "1 question for you", UPD, fab_state="question")
    px, py, pw, ph = x + P(8), y + H - P(84) - P(96) - P(250), W - P(16), P(240)
    floating_panel(s, px, py, pw, ph)
    L = px + P(16)
    mini_header(s, L, py + P(16), "One question")
    s.t(L, py + P(64), "„Für das Kontaktformular einen Spamschutz“", "footnote")
    s.lines(L, py + P(94), ["Which project is the contact form in?"], "body")
    bw = (CW - P(16) - P(16)) / 3
    for k, lab in enumerate(["Website", "Hansen", "Studio"]):
        button(s, L + k * (bw + P(8)), py + P(112), bw, lab, "primary", "compact")
    s.line(L, py + P(166), L + CW - P(16), py + P(166))
    text_button(s, L, py + P(196), "Answer by voice", icon="mic")
    text_button(s, L + P(200), py + P(196), "Later")
    s.t(L, py + P(226), "Later: it moves to Needs you.", "footnote")


def legend(s, x, y):
    s.t(x, y, "Der schwebende Knopf trägt den Zustand", "title", size=P(18))
    items = [("idle", "Bereit", "Tippen = zuhören"), ("listening", "Hört zu", "Panel offen"),
             ("working", "Arbeitet", "Ring läuft, Home bleibt nutzbar"),
             ("question", "Rückfrage", "Badge; Tippen öffnet die Frage")]
    for k, (st, a, b) in enumerate(items):
        cx = x + P(40) + k * P(380)
        fab(s, cx, y + P(56), st)
        s.t(cx + P(48), y + P(52), a, "row")
        s.t(cx + P(48), y + P(72), b, "subtitle")


def sheet_flow():
    n = 5
    s = Svg(int(n * W + (n + 1) * 60), int(H + 470))
    s.add(DEFS)
    s.t(60, 56, "Verity · ein Eingang für alles, was du sagst", "display", size=P(26))
    for i, f in enumerate([p_home, p_listen, p_todo, p_job, p_question]):
        f(s, 60 + i * (W + 60), 170)
    legend(s, 60, 170 + H + P(56))
    s.save("assistant-capture-flow.svg")


# ---------- sheet 2: new client ----------

HANSEN_UPD_RUN = [
    ("folder", "action", "Bäckerei Hansen · new", "Project set up", "Knowledge only · Verity may delegate", None),
    ("globe", "textMuted", "Bäckerei Hansen · Research", "Reading the website", "hansen-backstube.example, reviews",
     "spin"),
]


def n_speak(s, x, y):
    phone(s, x, y, "1 · Einsprechen", "Ein Satz reicht – Name und Website erkennt Verity")
    home_base(s, x, y, "1 question · login fix checked", UPD)
    scrim(s, x, y)
    px, py, pw, ph = x + P(8), y + H - P(330), W - P(16), P(316)
    floating_panel(s, px, py, pw, ph)
    L = px + P(16)
    mini_header(s, L, py + P(16), "Listening")
    s.circle(L + CW - P(52), py + P(29), P(4.5), fill="attention")
    s.t(L + CW - P(16), py + P(35), "0:14", "subtitle", "attention", "end")
    level_bars(s, L, py + P(68))
    s.lines(L, py + P(108), ["Richte ein neues Projekt für die", "Bäckerei Hansen ein. Schau dir",
                              "hansen-backstube.example an und sammel", "schon mal Infos über den Kunden."], "body")
    button(s, L, py + P(248), P(140), "Type instead", "secondary", "large")
    button(s, L + P(152), py + P(248), CW - P(168), "Done", "primary", "large")


def n_question(s, x, y):
    phone(s, x, y, "2 · Kurze Rückfrage", "Nur was Verity nicht ableiten kann")
    home_base(s, x, y, "1 question for you", UPD, fab_state="question")
    px, py, pw, ph = x + P(8), y + H - P(84) - P(96) - P(258), W - P(16), P(248)
    floating_panel(s, px, py, pw, ph)
    L = px + P(16)
    mini_header(s, L, py + P(16), "One question")
    s.lines(L, py + P(66), ["Will you build something for Hansen,", "or is this about the client only?"],
            "body")
    button(s, L, py + P(112), CW - P(16), "Client only · knowledge", "primary", "compact")
    button(s, L, py + P(160), CW - P(16), "Add a code repository", "primary", "compact")
    text_button(s, L, py + P(228), "Answer by voice", icon="mic")


def n_approve(s, x, y):
    phone(s, x, y, "3 · Freigabe", "Projekt anlegen ist deine Entscheidung – eine Karte")
    home_base(s, x, y, "1 approval for you", UPD, fab_state="question")
    px, py, pw, ph = x + P(8), y + H - P(84) - P(96) - P(372), W - P(16), P(362)
    floating_panel(s, px, py, pw, ph)
    L = px + P(16)
    mini_header(s, L, py + P(16), "Create project?")
    s.t(L, py + P(70), "Bäckerei Hansen", "title")
    rows = [("globe", "Website", "hansen-backstube.example"), ("folder", "Kind", "Client · knowledge only"),
            ("user", "Verity", "May delegate in this project"),
            ("check-square", "First job", "Research the client, build a profile")]
    for k, (ic, a, b) in enumerate(rows):
        ry = py + P(96) + k * P(42)
        tile(s, L, ry, ic, tappable=False, size=28)
        s.t(L + P(40), ry + P(12), a, "footnote", "textMuted")
        s.t(L + P(40), ry + P(30), b, "bodySmall")
    s.line(L, py + P(270), L + CW - P(16), py + P(270))
    button(s, L, py + P(286), P(200), "Create and start", "primary", "large")
    button(s, L + P(210), py + P(286), CW - P(226), "Edit", "secondary", "large")


def n_running(s, x, y):
    phone(s, x, y, "4 · Läuft im Hintergrund", "Recherche in einer Session des neuen Projekts")
    home_base(s, x, y, "Setting up Bäckerei Hansen", HANSEN_UPD_RUN + UPD[:1], fab_state="working",
              needs=False)
    L = x + M
    s.t(L, y + P(452), "Verity itself does not browse: the project", "footnote")
    s.t(L, y + P(468), "session reads the site, Verity reports back.", "footnote")


def n_result(s, x, y):
    phone(s, x, y, "5 · Ergebnis", "Profil im Projektwissen, offene Fragen an dich")
    verity_header(s, x, y + P(62), "Hansen profile ready · 2 questions")
    yy = y + P(140)
    section(s, x, yy, "Needs you · 1")
    L = x + M
    cy = yy + P(12)
    card(s, L, cy, CW, P(330), selected=False)
    s.t(L + P(16), cy + P(24), "Bäckerei Hansen · Research", "footnote", "textMuted")
    s.t(L + P(16), cy + P(48), "Client profile ready", "row")
    facts = ["Family bakery, 3 shops in Kiel since 1962",
             "Online pre-orders by phone and mail only",
             "Site: no booking, last update 2021",
             "Reviews praise bread, criticise waiting"]
    for k, f in enumerate(facts):
        ry = cy + P(76) + k * P(22)
        s.circle(L + P(20), ry - P(5), P(2.5), fill="textMuted")
        s.t(L + P(30), ry, f, "bodySmall", "textMuted")
    s.line(L + P(16), cy + P(172), L + CW - P(16), cy + P(172))
    s.t(L + P(16), cy + P(196), "Who is your contact there?", "body")
    button(s, L + P(16), cy + P(212), P(160), "From my mail", "primary", "compact")
    button(s, L + P(184), cy + P(212), CW - P(200), "I'll say", "primary", "compact")
    text_button(s, L + P(16), cy + P(292), "Open profile")
    text_button(s, L + P(160), cy + P(292), "Open project")
    yy2 = cy + P(346)
    section(s, x, yy2, "Updates · 1")
    update_row(s, x, yy2 + P(12), "folder", "action", "Bäckerei Hansen · new", "Project set up",
               "Knowledge only · Verity may delegate")
    tabbar(s, x, y)
    fab(s, x + W - P(48), y + H - P(84) - P(44), "idle")


def sheet_new_client():
    n = 5
    s = Svg(int(n * W + (n + 1) * 60), int(H + 220))
    s.add(DEFS)
    s.t(60, 56, "Verity · neues Projekt für einen Kunden", "display", size=P(26))
    for i, f in enumerate([n_speak, n_question, n_approve, n_running, n_result]):
        f(s, 60 + i * (W + 60), 170)
    s.save("assistant-capture-new-client.svg")


if __name__ == "__main__":
    sheet_flow()
    sheet_new_client()
