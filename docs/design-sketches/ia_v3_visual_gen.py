#!/usr/bin/env python3
"""Visual language exploration for the "Inbox + Projects" model, inside the design system.

Uses only the glow, gradient and signature allowances of docs/design-system.md: the Verity
presence pane (§5.8: 2 px signature→action edge, signature glow, V mark on a signature halo;
shown here on Home, which extends §5.8 and must be added to the design system first), the
Display headline whose second line may use signature (§6.2 explain), eyebrows in signature,
glow on success/attention status dots and on the selected card (§4 elevation), and the
success brand moment (pink check tile with glow and short confetti). Buttons never glow,
pink never marks something tappable.

Rendered with sharp (node render.cjs), so gradients, blur and opacity are real.
Run from the repository root: python3 -B docs/design-sketches/ia_v3_visual_gen.py
"""
import random
import agents_gen as g
from agents_gen import (Svg, P, M, CW, C, tint, tile, button, tag, dot_word, spinner_word,
                        card, filter_chips, phone, VMARK)
from ia_v2_gen import chip, monogram, PW, PH
from ia_v3_gen import tab_bar2, segmented, project_header, list_rows  # noqa: F401  (icons registered on import)

DEFS = f'''<defs>
<linearGradient id="edge" x1="0" y1="0" x2="1" y2="1">
  <stop offset="0" stop-color="{C["signature"]}"/><stop offset="1" stop-color="{C["action"]}"/></linearGradient>
<radialGradient id="halo"><stop offset="0" stop-color="{C["signature"]}" stop-opacity="0.55"/>
  <stop offset="1" stop-color="{C["signature"]}" stop-opacity="0"/></radialGradient>
<filter id="blur12" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="12"/></filter>
<filter id="blur24" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="24"/></filter>
<filter id="blur4" x="-100%" y="-100%" width="300%" height="300%"><feGaussianBlur stdDeviation="4"/></filter>
</defs>'''


def glow_rect(s, x, y, w, h, r, color, opacity=0.28, blur="blur24"):
    s.add(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{r * 1.5}" ry="{r * 1.5}" '
          f'fill="{C[color]}" fill-opacity="{opacity}" filter="url(#{blur})"/>')


def glow_dot(s, cx, cy, tone, r=P(4)):
    s.add(f'<circle cx="{cx}" cy="{cy}" r="{r * 2.2}" fill="{C[tone]}" fill-opacity="0.5" filter="url(#blur4)"/>')
    s.circle(cx, cy, r, fill=tone)


def presence_pane(s, x, y, w, h):
    """§5.8 pane: surface panel, 2 px signature→action edge, signature glow."""
    glow_rect(s, x, y, w, h, 16, "signature", 0.22)
    s.rect(x, y, w, h, 16, fill="surface")
    s.add(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{16 * 1.5}" ry="{16 * 1.5}" fill="none" '
          f'stroke="url(#edge)" stroke-width="{2 * 1.5}"/>')


def vmark_halo(s, cx, cy, size):
    s.add(f'<circle cx="{cx}" cy="{cy}" r="{size * 1.1}" fill="url(#halo)"/>')
    h = size * 0.62
    s.image(cx - h * 30 / 21 / 2, cy - h / 2, h * 30 / 21, h, VMARK)


def role_row(s, x, y, w, icon, name, doing, state):
    """Team row: action tile, name, what the role is doing now, dot-and-word with glow."""
    tile(s, x, y + P(10), icon)
    s.t(x + P(44), y + P(24), name, "row")
    s.t(x + P(44), y + P(42), doing, "subtitle")
    word, tone = state
    if tone == "spin":
        spinner_word(s, x + w, y + P(24), word)
    else:
        ww = len(word) * P(7) + P(14)
        glow_dot(s, x + w - ww + P(4), y + P(20), tone)
        s.t(x + w - ww + P(14), y + P(24), word, "subtitle", "textMuted")


def item_card(s, x, y, who, kind, title, ctx, message, actions, newest=False):
    h = P(60) + P(22) * len(message) + (P(52) if actions else P(12))
    if newest:
        glow_rect(s, x, y, CW, h, 16, "signature", 0.14, "blur12")
        s.rect(x, y, CW, h, 16, fill="surface", stroke="signature")
    else:
        card(s, x, y, CW, h)
    if who in ("verity",):
        s.rect(x + P(16), y + P(14), P(32), P(32), 10, fill=tint("text", "neutral"))
        vmark_halo(s, x + P(32), y + P(30), P(14))
    elif who in ("shield", "briefcase"):
        tile(s, x + P(16), y + P(14), who)
    else:
        monogram(s, x + P(16), y + P(14), who)
    s.t(x + P(60), y + P(30), title, "row")
    s.t(x + P(60), y + P(48), ctx, "subtitle")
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


# ---------- Home with Verity presence ----------

def home(s, x, y):
    phone(s, x, y, "Home · Verity presence", "§5.8-Pane auf Home: Briefing, Team bei der Arbeit, Eingabe")
    L = x + M
    # presence pane
    py, ph = y + P(64), P(246)
    presence_pane(s, L, py, CW, ph)
    vmark_halo(s, L + P(36), py + P(36), P(22))
    s.t(L + P(64), py + P(42), "Verity", "title")
    s.t(L + CW - P(16), py + P(42), "Mon 08:04", "subtitle", "textFaint", "end")
    s.t(L + P(16), py + P(92), "Good morning.", "display", size=P(26))
    s.t(L + P(16), py + P(122), "2 results · 1 question · 1 proposal", "display", "signature", size=P(19))
    # team at work line: transient status with spinner and pulsing placeholder
    s.circle(L + P(22), py + P(152), P(5), stroke="textMuted", sw=1.5)
    s.rect(L + P(22), py + P(144), P(6), P(6), 0, fill="surface")
    s.t(L + P(34), py + P(157), "Lead drafts the pricing page · Quality verifies PR #2028", "subtitle")
    s.rect(L + P(34), py + P(166), P(180), P(6), 3, fill=tint("text", "neutral"))
    s.rect(L + P(34), py + P(176), P(120), P(6), 3, fill=tint("text", "neutral"))
    # ask field with V mark and tonal mic
    fy = py + ph - P(16) - P(44)
    s.rect(L + P(16), fy, CW - P(32) - P(52), P(44), 12, fill="surfaceAlt", stroke="border")
    vmark_halo(s, L + P(16) + P(22), fy + P(22), P(10))
    s.t(L + P(16) + P(44), fy + P(27), "Tell Verity…", "body", "textFaint")
    s.rect(L + CW - P(16) - P(44), fy, P(44), P(44), 12, fill=tint("action", "fill"), stroke=tint("action", "border"))
    s.icon("mic", L + CW - P(16) - P(32), fy + P(12), P(20), "action")
    # eyebrow + cards
    cy = py + ph + P(32)
    s.t(L, cy, "For you", "eyebrow")
    s.t(L + CW, cy, "4", "label", "textMuted", "end")
    cy += P(12)
    cy = item_card(s, L, cy, "briefcase", ("RESULT", "success"), "Landing page rebuilt", "website · Lead · 20 min",
                   ["Hero, pricing and contact form are live", "on the preview. Quality verified."],
                   ["Approve", "Changes", "Preview"], newest=True)
    cy = item_card(s, L, cy, "shield", ("QUESTION", "attention"), "Validation library?", "website · Quality · 2 min",
                   ["Zod or Valibot for the contact form."], ["Zod", "Valibot", "Own answer"])
    tab_bar2(s, x, y, 0, badge=(0, 4))


# ---------- Project overview: team at work ----------

def overview(s, x, y):
    phone(s, x, y, "Project · Overview", "Rollen mit Live-Status, Glow nur auf Statuspunkten")
    L = x + M
    cy = project_header(s, x, y, "website", "2 repos · site · mail", 0)
    s.t(L, cy, "Team at work", "eyebrow")
    cy += P(12)
    card(s, L, cy, CW, P(3 * 60))
    rows = [("briefcase", "Lead", "Drafting the pricing page", ("Working", "spin")),
            ("shield", "Quality", "Verifying PR #2028 · 2 of 3 checks", ("Working", "spin")),
            ("mail", "Verity", "Handled 3 mails · 1 proposal for you", ("Done", "success"))]
    for i, (ic, name, doing, st) in enumerate(rows):
        ry = cy + i * P(60)
        if i:
            s.line(L + P(16), ry, L + CW - P(16), ry)
        role_row(s, L + P(16), ry + P(4), CW - P(32), ic, name, doing, st)
    cy += P(3 * 60) + P(32)
    s.t(L, cy, "Delivered today", "eyebrow")
    cy += P(12)
    card(s, L, cy, CW, P(3 * 54))
    done = [("Landing page rebuilt", "Lead · PR #2040 · awaiting your approval", "attention"),
            ("Fix login", "Quality · PR #2028 · verified and merged", "success"),
            ("Customer interview filed", "Verity · 2 decisions, 3 to-dos", "success")]
    for i, (t, sub, tone) in enumerate(done):
        yy = cy + i * P(54)
        if i:
            s.line(L + P(16), yy, L + CW - P(16), yy)
        glow_dot(s, L + P(24), yy + P(22), tone, P(3.5))
        s.t(L + P(44), yy + P(24), t, "bodySmall", "text")
        s.t(L + P(44), yy + P(42), sub, "footnote")
    cy += P(3 * 54) + P(32)
    s.t(L, cy, "Health", "eyebrow")
    cy += P(12)
    card(s, L, cy, CW, P(60))
    tile(s, L + P(16), cy + P(14), "alert", intent="attention")
    s.t(L + P(60), cy + P(28), "3 vulnerabilities", "bodySmall", "text")
    s.t(L + P(60), cy + P(46), "Scan 1 h ago · fix proposed", "footnote")
    chip(s, L + CW - P(16) - P(88), cy + P(12), "Repair")
    tab_bar2(s, x, y, 1)


# ---------- Result approved: brand moment ----------

def approved(s, x, y):
    phone(s, x, y, "Result · approved", "Brand-Moment: Check-Tile mit Glow, Konfetti, Signatur")
    L = x + M
    g.nav_back(s, L, y + P(74), "Home")
    cx, cy = x + PW / 2, y + P(300)
    # confetti (short, signature/action/success)
    rnd = random.Random(7)
    for _ in range(26):
        ang = rnd.uniform(0, 6.283)
        d = rnd.uniform(P(64), P(130))
        if cy + d * __import__("math").sin(ang) > cy + P(52):
            continue
        col = rnd.choice(["signature", "action", "success"])
        s.add(f'<rect x="{cx + d * __import__("math").cos(ang)}" y="{cy + d * __import__("math").sin(ang)}" '
              f'width="{P(4)}" height="{P(8)}" rx="2" fill="{C[col]}" fill-opacity="{rnd.uniform(0.5, 1):.2f}" '
              f'transform="rotate({rnd.uniform(0, 360):.0f} {cx + d * __import__("math").cos(ang)} {cy + d * __import__("math").sin(ang)})"/>')
    s.add(f'<circle cx="{cx}" cy="{cy}" r="{P(44)}" fill="{C["signature"]}" fill-opacity="0.45" filter="url(#blur24)"/>')
    s.rect(cx - P(36), cy - P(36), P(72), P(72), 16, fill=tint("signature", "fill"), stroke=tint("signature", "border"))
    s.icon("check", cx - P(18), cy - P(18), P(36), "signature")
    s.t(cx, cy + P(84), "Published", "display", "text", "middle")
    s.t(cx, cy + P(110), "Landing page is live.", "display", "signature", "middle", size=P(20))
    s.t(cx, cy + P(140), "PR #2040 merged · site deployed · Quality verified", "subtitle", "textMuted", "middle")
    s.t(cx, cy + P(160), "Lead files the result in the project knowledge.", "footnote", "textFaint", "middle")
    # next up
    ny = y + PH - P(84) - P(140)
    s.t(L, ny, "Next for you", "eyebrow")
    card(s, L, ny + P(12), CW, P(60))
    tile(s, L + P(16), ny + P(26), "shield")
    s.t(L + P(60), ny + P(40), "Validation library?", "bodySmall", "text")
    s.t(L + P(60), ny + P(58), "website · Quality · 2 min", "footnote")
    s.icon("chevron-right", L + CW - P(30), ny + P(34), P(16), "textFaint")
    button(s, L, y + PH - P(84) - P(60), CW, "Continue", "secondary")
    tab_bar2(s, x, y, 0, badge=(0, 3))


def sheet():
    s = Svg(int(3 * PW + 4 * 60), int(PH + 200))
    s.add(DEFS)
    home(s, 60, 130)
    overview(s, 60 + PW + 60, 130)
    approved(s, 60 + 2 * (PW + 60), 130)
    s.save("ia-v3-visual-home.svg")


if __name__ == "__main__":
    sheet()
