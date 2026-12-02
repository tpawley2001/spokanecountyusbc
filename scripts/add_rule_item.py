#!/usr/bin/env python3
"""Add one numbered rule to the rules page of a tournament entry PDF, right after its last numbered rule.

The rules page is rebuilt from two slices of itself: everything above the insert point stays where it
is, everything below moves down by the height of the new rule. The front page (and its form fields) is
not touched. First used 2026-12-02 for the tie rule (Tyson + Tina).

    python3 scripts/add_rule_item.py            # all forms in SPECS, writes in place
"""
import sys
from pathlib import Path
import pymupdf

ROOT = Path(__file__).resolve().parent.parent
FONTS = "/usr/share/fonts/truetype/liberation"

TIE = ("<b>Ties:</b> Unless these rules state another way to break a tie (such as a roll-off), ties will be decided "
       "as follows. In handicap events, the tie goes to the entry with the higher scratch score. In scratch events, "
       "or when a handicap tie is also tied on scratch, the tied entries split equally the prizes for the positions "
       "they occupy. For example, if two entries tie for 3rd place, they split the 3rd and 4th place prizes equally "
       "and the next entry receives the 5th place prize.")

# after: bottom of the last numbered rule; gap: space between rules; lh: line height (all measured from the PDF).
# max_bottom: lowest the page content may reach; if the new rule pushes it lower, the whole page content
# (from `top` down) is scaled about the page centre just enough to fit (BVL: its rules fill the page).
SPECS = {
    "senior-championships-entry": dict(label="13.", num_x=43.3, text_x=64.9, right=571, after=519.5, gap=5,
                                       lh=11.0, size=9, serif=False),
    "bvl-veterans-doubles-entry": dict(label="11.", num_x=55.3, text_x=76.9, right=583, after=624, gap=17.5,
                                       lh=14.9, size=12.5, serif=False, max_bottom=760, top=36),
    "holiday-smash-entry": dict(label="12.", num_x=43.3, text_x=64.9, right=571.7, after=528.5, gap=7,
                                lh=13.2, size=10, serif=False),
    "youth-championships-entry": dict(label="17)", num_x=24.7, text_x=42.7, right=573, after=605.5, gap=6,
                                      lh=12.0, size=11, serif=True),
    "queens-tournament-entry": dict(label="17.", num_x=54.1, text_x=72.1, right=576, after=583.5, gap=15.6,
                                    lh=13.8, size=12, serif=True),
}

CSS = """
@font-face {font-family: R; src: url(%(f)s-Regular.ttf);}
@font-face {font-family: R; src: url(%(f)s-Bold.ttf); font-weight: bold;}
* {font-family: R; font-size: %(size)spt; line-height: %(lh)spt; margin: 0; padding: 0; text-align: %(align)s;}
"""


def content_bottom(page):
    ys = [b[3] for b in page.get_text("blocks") if b[4].strip()]
    ys += [d["rect"].y1 for d in page.get_drawings()]
    return max(ys)


def add_rule(pdf_path, s, body_html):
    doc = pymupdf.open(pdf_path)
    src = pymupdf.open(pdf_path)
    old = doc[-1]
    W, H = old.rect.width, old.rect.height
    arch = pymupdf.Archive(FONTS)
    css = CSS % dict(f="LiberationSerif" if s["serif"] else "LiberationSans", size=s["size"], lh=s["lh"],
                     align="justify")
    css_l = css.replace("justify", "left")

    # measure the new rule's height
    probe = pymupdf.open().new_page(width=W, height=H)
    spare, _ = probe.insert_htmlbox(pymupdf.Rect(s["text_x"], 0, s["right"], H), f"<p>{body_html}</p>",
                                    css=css, archive=arch, scale_low=1)
    tb = [b for b in probe.get_text("blocks") if b[4].strip()]
    top_off = min(b[1] for b in tb)        # htmlbox puts half-leading above the first line
    block_h = max(b[3] for b in tb) - top_off
    shift = s["gap"] + block_h
    bottom = content_bottom(old)
    limit = s.get("max_bottom", H - 24)
    top = s.get("top", 0)
    k = min(1.0, (limit - top) / (bottom + shift - top))

    def T(r):                              # original page coords -> scaled placement
        r = pymupdf.Rect(r)
        return pymupdf.Rect(W / 2 + (r.x0 - W / 2) * k, top + (r.y0 - top) * k,
                            W / 2 + (r.x1 - W / 2) * k, top + (r.y1 - top) * k)

    def placed_css(c):
        return c.replace(f"{s['size']}pt", f"{s['size'] * k:.2f}pt").replace(f"{s['lh']}pt", f"{s['lh'] * k:.2f}pt")

    links = old.get_links()
    new = doc.new_page(width=W, height=H)
    cut = s["after"] + 0.5 * s["gap"]
    y0 = s["after"] + s["gap"] - top_off
    i = len(src) - 1
    new.show_pdf_page(T((0, 0, W, cut)), src, i, clip=pymupdf.Rect(0, 0, W, cut))
    if bottom > cut:                       # something below the last rule (mail-to box etc.)
        new.show_pdf_page(T((0, cut + shift, W, bottom + shift + 2)), src, i, clip=pymupdf.Rect(0, cut, W, bottom + 2))
    new.insert_htmlbox(T((s["num_x"], y0, s["text_x"], y0 + s["lh"] * 2)), f"<p>{s['label']}</p>",
                       css=placed_css(css_l), archive=arch, scale_low=1)
    new.insert_htmlbox(T((s["text_x"], y0, s["right"], y0 + top_off * 2 + block_h + 4)), f"<p>{body_html}</p>",
                       css=placed_css(css), archive=arch, scale_low=1)
    for ln in links:                      # keep mailto/web links, moved with their text
        r = pymupdf.Rect(ln["from"])
        if r.y0 >= cut:
            r = r + (0, shift, 0, shift)
        ln["from"] = T(r)
        ln.pop("xref", None); ln.pop("id", None)
        new.insert_link(ln)
    n = len(doc)
    doc.move_page(n - 1, n - 2)           # new page before the old rules page
    doc.delete_page(n - 1)
    doc.subset_fonts()                     # htmlbox embeds whole fonts; the site fills with its own Helvetica
    out = pdf_path.with_suffix(".new.pdf")
    doc.save(out, garbage=4, deflate=True, deflate_fonts=True)
    doc.close(); src.close()
    out.replace(pdf_path)
    return block_h, shift, k


if __name__ == "__main__":
    names = sys.argv[1:] or list(SPECS)
    for name in names:
        h, sh, k = add_rule(ROOT / "forms" / f"{name}.pdf", SPECS[name], TIE)
        print(f"{name}: rule {SPECS[name]['label']} added, {h:.0f}pt tall, rest moved down {sh:.0f}pt, scale {k:.3f}")
