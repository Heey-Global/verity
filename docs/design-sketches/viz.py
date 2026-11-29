"""Content-bearing graphics shared by the rich mockups: preview thumbnails (stand-ins for
real screenshots), a single-series sparkline, progress rings and a meter. Dataviz rules:
2 px marks, status colour never alone, text in text tokens."""
import math
from agents_gen import P, C, tint

_n = [0]
DEFS = f'''<linearGradient id="heroimg" x1="0" y1="0" x2="1" y2="1">
  <stop offset="0" stop-color="{C["signature"]}" stop-opacity="0.35"/>
  <stop offset="1" stop-color="{C["action"]}" stop-opacity="0.35"/></linearGradient>'''


def _clip(s, x, y, w, h):
    _n[0] += 1
    cid = f"thumb{_n[0]}"
    s.add(f'<clipPath id="{cid}"><rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{10 * 1.5}" ry="{10 * 1.5}"/></clipPath>')
    s.add(f'<g clip-path="url(#{cid})">')
    s.rect(x, y, w, h, 10, fill="surfaceAlt")


def _end(s, x, y, w, h):
    s.add('</g>')
    s.rect(x, y, w, h, 10, fill="none", stroke="border")


def thumb_landing(s, x, y, w, h):
    """Website preview: nav, hero with image, three pricing tiers."""
    _clip(s, x, y, w, h)
    pad = w * 0.06
    sa = "surfaceAlt"
    s.rect(x + pad, y + pad, w * 0.18, h * 0.05, 2, fill=tint("text", "fill", sa))
    for i in range(3):
        s.rect(x + w - pad - (i + 1) * w * 0.12, y + pad, w * 0.09, h * 0.05, 2, fill=tint("text", "neutral", sa))
    hy = y + h * 0.16
    s.rect(x + pad, hy, w * 0.5, h * 0.07, 2, fill=tint("text", "border", sa))
    s.rect(x + pad, hy + h * 0.1, w * 0.4, h * 0.07, 2, fill=tint("text", "border", sa))
    s.rect(x + pad, hy + h * 0.22, w * 0.3, h * 0.04, 2, fill=tint("text", "fill", sa))
    s.rect(x + pad, hy + h * 0.32, w * 0.2, h * 0.09, 4, fill=tint("action", "border", sa))
    s.add(f'<rect x="{x + w * 0.6}" y="{hy}" width="{w * 0.34}" height="{h * 0.42}" rx="6" fill="url(#heroimg)"/>')
    ty = y + h * 0.66
    for i in range(3):
        tx = x + pad + i * (w - 2 * pad) / 3
        tw = (w - 2 * pad) / 3 - pad / 2
        s.rect(tx, ty, tw, h * 0.28, 4, fill=tint("text", "neutral", sa),
               stroke=tint("action", "border", sa) if i == 1 else None)
        s.rect(tx + tw * 0.15, ty + h * 0.05, tw * 0.5, h * 0.04, 2, fill=tint("text", "fill", sa))
        s.rect(tx + tw * 0.15, ty + h * 0.12, tw * 0.35, h * 0.06, 2, fill=tint("text", "border", sa))
    _end(s, x, y, w, h)


def thumb_code(s, x, y, w, h):
    """Repository preview: a diff with removed and added lines."""
    _clip(s, x, y, w, h)
    pad = w * 0.06
    sa = "surfaceAlt"
    lh = h / 9
    widths = [0.5, 0.7, 0.4, 0.8, 0.6, 0.75, 0.45, 0.65]
    kinds = ["n", "n", "r", "a", "a", "n", "a", "n"]
    for i, (wf, k) in enumerate(zip(widths, kinds)):
        ly = y + pad + i * lh
        if k == "r":
            s.rect(x, ly - lh * 0.15, w, lh * 0.8, 0, fill=tint("attention", "neutral", sa))
        if k == "a":
            s.rect(x, ly - lh * 0.15, w, lh * 0.8, 0, fill=tint("success", "neutral", sa))
        col = {"n": tint("text", "fill", sa), "r": tint("attention", "border", sa), "a": tint("success", "border", sa)}[k]
        s.rect(x + pad + w * 0.1, ly, (w - 2 * pad) * wf * 0.8, lh * 0.45, 2, fill=col)
        s.rect(x + pad, ly, w * 0.05, lh * 0.45, 2, fill=tint("text", "neutral", sa))
    _end(s, x, y, w, h)


def thumb_docs(s, x, y, w, h):
    """Documentation site preview: sidebar and a text page."""
    _clip(s, x, y, w, h)
    pad = w * 0.06
    sa = "surfaceAlt"
    s.rect(x, y, w * 0.28, h, 0, fill=tint("text", "neutral", sa))
    for i in range(6):
        s.rect(x + pad * 0.7, y + pad + i * h * 0.13, w * 0.16, h * 0.05, 2,
               fill=tint("action", "border", sa) if i == 1 else tint("text", "fill", sa))
    cx = x + w * 0.34
    s.rect(cx, y + pad, w * 0.4, h * 0.09, 2, fill=tint("text", "border", sa))
    for i in range(6):
        s.rect(cx, y + pad + h * 0.17 + i * h * 0.11, (w - cx + x - pad) * (0.9 if i % 3 else 0.6), h * 0.045, 2,
               fill=tint("text", "fill", sa))
    _end(s, x, y, w, h)


def sparkline(s, x, y, w, h, values, color="action"):
    n = len(values)
    mx = max(values) or 1
    pts = [(x + i * w / (n - 1), y + h - v / mx * h * 0.9) for i, v in enumerate(values)]
    poly = " ".join(f"{px:.1f},{py:.1f}" for px, py in pts)
    s.add(f'<polygon points="{x},{y + h} {poly} {x + w},{y + h}" fill="{C[color]}" fill-opacity="0.14"/>')
    s.add(f'<polyline points="{poly}" fill="none" stroke="{C[color]}" stroke-width="{2 * 1.5}" '
          f'stroke-linejoin="round" stroke-linecap="round"/>')
    ex, ey = pts[-1]
    s.circle(ex, ey, P(4), fill=color)
    s.circle(ex, ey, P(4), fill="none", stroke="surface", sw=1.5)


def ring(s, cx, cy, r, frac, color="action"):
    circ = 2 * math.pi * r
    s.add(f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="none" stroke="{tint("text", "fill")}" stroke-width="{2 * 1.5}"/>')
    s.add(f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="none" stroke="{C[color]}" stroke-width="{2 * 1.5}" '
          f'stroke-linecap="round" stroke-dasharray="{circ * frac:.1f} {circ:.1f}" transform="rotate(-90 {cx} {cy})"/>')


def meter(s, x, y, w, frac, color="action"):
    s.rect(x, y, w, P(6), 3, fill=tint("text", "fill"))
    s.rect(x, y, w * frac, P(6), 3, fill=color)
