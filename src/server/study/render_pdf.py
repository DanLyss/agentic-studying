"""PDF → PNG каждой страницы и её текст. Страницы не переписываются: это слайды лектора как есть.

usage: render_pdf.py <file.pdf> <out_dir> <prefix>   (печатает JSON [{"image", "text"}])
"""

import json
import os
import sys

import pymupdf


def main() -> None:
    src, out, prefix = sys.argv[1:4]
    pages = []
    with pymupdf.open(src) as doc:
        if doc.page_count > 400:
            sys.exit("больше 400 страниц — раздели файл")
        for i, page in enumerate(doc, 1):
            name = f"{prefix}-p{i:03d}.png"
            zoom = min(2.0, 1800 / max(page.rect.width, 1))
            page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom)).save(os.path.join(out, name))
            pages.append({"image": name, "text": page.get_text().strip()})
    json.dump(pages, sys.stdout, ensure_ascii=False)


if __name__ == "__main__":
    main()
