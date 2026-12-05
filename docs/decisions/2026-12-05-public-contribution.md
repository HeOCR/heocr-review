# 2026-12-05 public contribution: privacy notice and adults line

The lead relayed Shay's approval verbatim on 2026-12-05 at about 17:10, "מאשר את שתי התוספות". It covers:

1. The privacy notice for the public contribution event (`/contribute`, [#134](https://github.com/HeOCR/heocr-review/pull/134)),
   in Hebrew and English, as published in `public/privacy.html` (items `contribute-privacy-he` and `contribute-privacy-en`).
2. The adults-only line shown with the consent and recorded per upload by its SHA-256:
   HE "אני בן/בת 18 ומעלה." / EN "I am 18 or older." It is set in the `CONTRIB_CONFIG` Worker setting (`adult`).

The consent wording of the event is PH2's approved CC0 text, word for word (lead's decision, 2026-12-05), under the
version `contrib-2026-12-06-1`.

Shay also allowed the event to open to everyone as soon as it is deployed and tested (relayed by the lead, 2026-12-05),
rather than at Sunday 08:00.

`PRIVACY_VERSION` is `2026-12-05-v4`. The contribution terms version stays `2026-11-18-v1`. The privacy version is
shown on the public pages only; no reviewer is asked to consent again.

The SHA-256 pins cover the exact UTF-8 text inside each notice item, with no trailing newline.

- EN `7c8e940e6deaca8126175d7f60b2771314eb418ab3e4ea8717a0c1d67940f58a`
- HE `bae85a702919968d6186af386591febdd64d59eda36bad7d784bdfa95314624b`

tables[claude/claude-code#shay-macbook-m4]@heocr/opensource
