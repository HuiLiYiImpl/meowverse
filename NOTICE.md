# THIRD-PARTY NOTICES & ATTRIBUTION

MEOWVERSE V2 integrates and adapts open-source 3D holographic card rendering techniques and libraries under their respective licenses.

## 1. PrismDeck Forge (MIT License)

- Repository: https://github.com/h320506/prismdeck-forge
- Upstream Commit Pinned: `82dbce681e507e175e6841e6d7be9314ebaf13be` (2026-10-24)
- License: MIT License (full text preserved in `third-party/prismdeck-forge/LICENSE`)
- Upstream Origin: Derived from RuiC Card Skill (https://github.com/HRuiCcc/RuiC-card-skill, Copyright (c) 2026 HRuiCcc, MIT License)
- Reused Capabilities:
  - A+B dual-layer background parallax + bleed overscan + mirrored Gaussian ambient backdrop shader model
  - 8 material finishes (`pearl`, `silver`, `original`, `gold`, `matte`, `gloss`, `brushed`, `holo`) & view-dependent specular sweep shader
  - Alpha-channel morphological silhouette rim contour shader
  - Floating 3D holographic effect mesh (`fxMesh`) & prism glint shader
  - `assets/card-models/card.glb` 3D card mesh geometry (code/model license per upstream `ASSETS_LICENSES.md`)
  - DeviceOrientation gyroscope parallax with drift compensation, drag-rotate, pinch/wheel zoom, front/back flip, and CSS-3D non-WebGL fallback design
- Excluded Non-Code Upstream Assets (NOT redistributed):
  - `assets/subject.png`, `assets/background.png`, `assets/lineart.png`, `assets/text.png` (third-party character art without redistribution rights)
  - `assets/effects/*.png` (replaced with 100% original procedurally generated effect textures under `assets/effects/*.webp`, MIT licensed by MEOWVERSE)

## 2. Three.js (MIT License)

- Project: https://github.com/mrdoob/three.js
- Version: 0.170.0
- License: MIT License

## 3. GSAP (Standard "No Charge" License)

- Project: https://gsap.com/
- Version: 3.12.5

## 4. Demonstration Cat Photography & Audio

- Legacy showcase/preview cat portraits and real cat meow/purr recordings are sourced from Wikimedia Commons under CC0 / CC BY / CC BY-SA / Public Domain licenses. Full per-file attribution is recorded in `assets/credits.json`.
- Formal V2 draws retrieve transparent cat PNG/WebP assets from the configured Cat PNG Collector service and persist per-item `sources` (author, source page, license) in `storage/cats/<collectorId>/metadata.json`.
