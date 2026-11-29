# Approved site artwork

Source: the owner-approved Claude Artifact "FloFi — site aprovado" (Design canvas, version `1793715580-4561`,
https://claude.ai/artifact/J3bchkuJGMxPGDNVAycYUR). These are the artifact's own uploaded SVG assets, copied byte for byte;
no artifact runtime, script or remote reference was imported. Each of these nine artifact files is a static SVG (no script,
`foreignObject`, link or embedded raster). The KAN-31 protocol marks below have their own sources.

| Product asset | Artifact asset | SHA-256 |
| --- | --- | --- |
| `flofi-mark.svg` | `/_blob/5f9f444869e49316c1d93694fc5dbb7d` | `656b58bc12b0a05e8a6e33b9b8b33d63be19fe672443e00bd03fc959dc689f25` |
| `flofi-mark-on-dark.svg` | `/_blob/22c6034de2e454f16546166535579fdc` | `997261fe43a8e6ac68a486a3ed0cecfad172cef5adf711a0918ff8e742165be0` |
| `flofi-wordmark.svg` | `/_blob/0244b7751240f8783d6462579ae25102` | `710dae992354c657c157efa4c41ff091d6b232ef344c62c0e45ed853f1747baa` |
| `flofi-wordmark-on-dark.svg` | `/_blob/e791571932a4ee688a318786c0c42b89` | `8c25f0a094c0fb4822a48fa6a6e033d90072eb05c1c8a0ea73ac7f2570c12165` |
| `mascot-wave.svg` | `/_blob/f4a4f70ca597754d1c390273caa342d0` | `d62e60dc25f9d586be152d7af3b9dcda23a49c89f8803d895343e188473a4940` |
| `mascot-coin.svg` | `/_blob/ff11511f427e20a26d9ee373f15c3692` | `70ba5cc97f2c1f942dcb452aa75b0ef2f9a33257ed5f263400fb61f469cc14dd` |
| `mascot-check.svg` | `/_blob/06197a25c544a7f97000b8eb405d4167` | `183b1aa26ac82b3c309177cb317a2e9436f8f45ad8af9f4593c57ef31b8e0d74` |
| `mascot-search.svg` | `/_blob/ada107ca3f0503190cbe8d06c9cf21f4` | `30bbed247cab400d9863f97b0eb9c8dd7ed2148d2835e2f7b2229ce40c788528` |
| `mascot-cheer.svg` | `/_blob/a4a9dc28af8d01f444386aa7ba2ddcc2` | `7f3e333fb5e0238562637130b9a60abd0530b5f642b58e6cc17a7f584020e1ff` |

## KAN-31 protocol marks (landing illustration)

The animated illustration's Aave, Uniswap, Jupiter and Orca cards show each protocol's own mark, self-hosted. Logos and trademarks remain
owned by their respective brands; they are not covered by the application's AGPL source license, and they identify illustrative
scenarios, not partnerships. Retrieved 2026-11-28 and verified byte for byte on a second download.

| Product asset | Source | SHA-256 |
| --- | --- | --- |
| `protocol-aave.svg` | `Aave Brand Assets/Aave Logo/Logomark Light.svg` in Aave's brand kit `https://aave.com/aave-brand-assets.zip` (linked from https://aave.com/brand; archive SHA-256 `8d98a8119ff1476a9e3f28e2739f757f52acab9c49cb3e07b644e9ef6525cf63`), unmodified | `025ee678cc531c0a818424d33d9a8bf061e22353858a5c34ae6373f5c94f1a28` |
| `protocol-jupiter.svg` | `JupiterLogo/logo-bright.svg` in Jupiter's brand kit `https://github.com/jup-ag/docs/blob/main/static/files/brand-kit/jupiter-brand-kit.zip` (linked from https://developers.jup.ag/docs/resources/brand-kit; Git blob `1594222dc435f7e8ab3c446ba5defa6f0bd7d4c1`, archive SHA-256 `3a4bf9229af1806a8e59524f7b78c1a183ab961fb77fcd8c003c5d9320136de1`), unmodified | `f94a46d67790024d7878a5eb7715ed7773a916a640df9c87f1f77432d6376e08` |
| `protocol-orca.png` | Orca's own site icon `https://www.orca.so/images/favicon.png` (32 × 32 PNG, the mark Orca serves for its site; Orca publishes no separate brand kit that we found), unmodified | `157b6c282f0b5d788c99c137447fed735c245431bb6ded83ad9123207d2dcd70` |
| Uniswap | reuses `../crypto/tokens/uni.svg` (the verified CC0 UNI mark recorded in `../crypto/sources.md`); no new file | — |

Both SVGs were inspected before copying: `svg`, `g`, `path`, `defs`, `clipPath`, `linearGradient` and `stop` only, internal `url(#…)` fills, no
script, event handler, `foreignObject`, DOCTYPE/entity or external reference. The existing token mark `../crypto/tokens/aave.svg` is AAVE's
earlier token glyph, not Aave's current logomark, so it is not reused here.
