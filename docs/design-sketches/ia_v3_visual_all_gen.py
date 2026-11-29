#!/usr/bin/env python3
"""All screens of the confirmed "Inbox + Projects" model in the visual language of
ia_v3_visual_gen.py. Patches the flat generators (section labels become signature
eyebrows, status dots get their allowed glow, every sheet carries the gradient/filter
defs) and adds the scrolled Home inbox with Verity's suggested answer per item.

Run from the repository root: python3 -B docs/design-sketches/ia_v3_visual_all_gen.py
"""
from contextlib import contextmanager

import agents_gen as g
import ia_v3_gen as v3
import ia_v3_visual_gen as vis
from agents_gen import Svg, P, M, CW, C, tint, tile, tag, card, phone
from ia_v2_gen import PW, PH, chip, monogram

# ---- patches -------------------------------------------------------------

_orig_t = Svg.t
_orig_save = Svg.save


def _t(self, x, y, s, style="body", color=None, anchor="start", size=None):
    # Section headers (label without explicit colour) become content-screen eyebrows (§3).
    if style == "label" and color is None:
        style = "eyebrow"
    return _orig_t(self, x, y, s, style, color, anchor, size)



def _save(self, name):
    added_defs = vis.DEFS not in self.parts
    if added_defs:
        self.parts.insert(0, vis.DEFS)
    try:
        return _orig_save(self, name)
    finally:
        if added_defs:
            self.parts.pop(0)


def _dot_word(s, x, y, word, tone, anchor="start"):
    w = len(word) * P(7) + P(14)
    if anchor == "end":
        x -= w
    if tone in ("success", "attention"):
        vis.glow_dot(s, x + P(4), y - P(4), tone)
    else:
        s.circle(x + P(4), y - P(4), P(4), fill="textFaint")
    s.t(x + P(14), y, word, "subtitle", "textMuted")


@contextmanager
def visual_style():
    previous = Svg.t, Svg.save, v3.dot_word
    Svg.t, Svg.save, v3.dot_word = _t, _save, _dot_word
    try:
        yield
    finally:
        Svg.t, Svg.save, v3.dot_word = previous


# ---- Home, scrolled: compact presence + items with Verity's suggestion ----

def suggestion(s, x, y, text):
    vis.vmark_halo(s, x + P(8), y - P(5), P(7))
    s.t(x + P(20), y, text, "footnote", "textMuted")


def item(s, x, y, who, kind, title, ctx, message, suggest, actions, newest=False):
    h = P(60) + P(22) * len(message) + P(20) + (P(52) if actions else P(12))
    if newest:
        vis.glow_rect(s, x, y, CW, h, 16, "signature", 0.14, "blur12")
        s.rect(x, y, CW, h, 16, fill="surface", stroke="signature")
    else:
        card(s, x, y, CW, h)
    if who in ("shield", "briefcase", "mail"):
        tile(s, x + P(16), y + P(14), who)
    elif who == "verity":
        s.rect(x + P(16), y + P(14), P(32), P(32), 10, fill=tint("text", "neutral"))
        vis.vmark_halo(s, x + P(32), y + P(30), P(14))
    else:
        monogram(s, x + P(16), y + P(14), who)
    s.t(x + P(60), y + P(30), title, "row")
    s.t(x + P(60), y + P(48), ctx, "subtitle")
    tag(s, x + CW - P(16), y + P(20), kind[0], kind[1], "end")
    my = y + P(76)
    for i, line in enumerate(message):
        s.t(x + P(16), my + i * P(22), line, "body", "textMuted" if i else "text")
    sy = my + P(22) * len(message)
    suggestion(s, x + P(16), sy, suggest)
    if actions:
        ax = x + P(16)
        for i, a in enumerate(actions):
            ax = chip(s, ax, sy + P(14), a, primary=(i == 0))
    return y + h + P(10)


def home_scrolled(s, x, y):
    phone(s, x, y, "Home · gescrollt", "Präsenz kompakt, jede Karte mit Veritys Vorschlag")
    L = x + M
    # compact presence bar (the pane folded while scrolling)
    py = y + P(56)
    vis.presence_pane(s, L, py, CW, P(48))
    vis.vmark_halo(s, L + P(24), py + P(24), P(12))
    s.t(L + P(44), py + P(29), "2 results · 1 question · 1 proposal", "bodySmall", "text")
    s.icon("mic", L + CW - P(34), py + P(14), P(20), "action")
    cy = py + P(48) + P(24)
    s.t(L, cy, "For you", "label")
    cy += P(12)
    cy = item(s, L, cy, "briefcase", ("RESULT", "success"), "Landing page rebuilt", "website · Lead · 20 min",
              ["Hero, pricing and contact form are live", "on the preview. Quality verified."],
              "Verity: approve; matches the pricing decision", ["Approve", "Changes", "Preview"], newest=True)
    cy = item(s, L, cy, "shield", ("QUESTION", "attention"), "Validation library?", "website · Quality · 2 min",
              ["Zod or Valibot for the contact form."],
              "Verity: Zod, website-api already uses it", ["Zod", "Valibot", "Own answer"])
    cy = item(s, L, cy, "verity", ("PROPOSAL", "neutral"), "Follow-up for Anna", "Verity · after Weekly sync",
              ["Send a summary and the pricing draft."],
              "Verity: drafted; sending needs your approval", ["Draft mail", "Dismiss"])
    v3.tab_bar2(s, x, y, 0, badge=(0, 4))


def sheet_inbox():
    s = Svg(int(3 * PW + 4 * 60), int(PH + 200))
    home_scrolled(s, 60, 130)
    v3.projects(s, 60 + PW + 60, 130)
    v3.result(s, 60 + 2 * (PW + 60), 130)
    s.save("ia-v3-visual-inbox.svg")


if __name__ == "__main__":
    with visual_style():
        sheet_inbox()
        v3.sheet_project("ia-v3-visual-project.svg")
        v3.sheet_knowledge("ia-v3-visual-knowledge-result.svg")
        v3.sheet_watch("ia-v3-visual-watch.svg")
        vis.sheet()
