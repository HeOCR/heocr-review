#!/usr/bin/env python3
"""Build the notebook TRAIN candidate from two pinned HeOCR htext artifacts."""

import argparse
import hashlib
import json
import unicodedata
from pathlib import Path

SOURCES = (
    (
        'tsel/plain.txt', '2466941c5be91ec12813726f678daf0fe5eaf2a3378fdd6ea40405741f8fbdb6',
        400, 'tsel-haolam', 'צל העולם', 'Tsel HaOlam', 'Amsterdam 1733 (Project Gutenberg 61024)',
        'https://huggingface.co/datasets/HeOCR/htext-tsel-haolam/tree/c95c9a349a1f9a9d1972489c1b1d25b23fc24dbb',
    ),
    (
        'gutenberg/gutenberg_lines_plain_v1.txt', '7f91ae47cc68a943e3e21fd7c8f6915fae4b33ee6564188e7ff99291c3faf662',
        4470, 'ha-tsofeh', 'הצופה לבית ישראל', 'Ha-Tsofeh le-Veit Yisrael', 'Project Gutenberg 45252',
        'https://huggingface.co/datasets/HeOCR/htext-gutenberg/tree/1f7432ee0240c0a23b44347cb1612c454fe78eed',
    ),
)
LINES_PER_PAGE = 32


def catalog(root):
    prompts = []
    for filename, pin, first, key, he, en, edition, url in SOURCES:
        raw = (root / filename).read_bytes()
        if hashlib.sha256(raw).hexdigest() != pin:
            raise ValueError(f'{filename} differs from the pinned htext release')
        last = first + LINES_PER_PAGE - 1
        lines = raw.decode('utf-8').splitlines()[first - 1:last]
        if len(lines) != LINES_PER_PAGE or any(
            not line or line != line.strip() or len(line) > 110 or
            any(unicodedata.category(char) in ('Cc', 'Cf') for char in line) for line in lines
        ):
            raise ValueError(f'{filename} does not have a valid 32-line notebook page at {first}–{last}')
        prompts.append({'id': key, 'title': {'he': he, 'en': en}, 'source': {'url': url, 'edition': edition,
            'rights': 'public-domain', 'artifactSha256': pin, 'location': f'{Path(filename).name}:{first}–{last}'},
            'lines': lines})
    return {'schema': 'heocr.notebook_catalog.v1', 'split': 'TRAIN', 'public': True, 'prompts': prompts}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source_root', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    payload = (json.dumps(catalog(args.source_root), ensure_ascii=False, indent=2) + '\n').encode('utf-8')
    args.output.write_bytes(payload)
    print(hashlib.sha256(payload).hexdigest())
