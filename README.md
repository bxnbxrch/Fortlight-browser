# Fortlight

An original browser battle royale prototype built with three.js: jump off the Skybarge airship, skydive onto an island, loot chests, harvest materials (hit the amber weak spot for double), build walls/floors/ramps/cones, fight bots and outlast a shrinking storm. Two players can team up (co-op vs bots) over PeerJS.

## Run locally

It's a static site, so any static server works:

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000. GitHub Pages serves it as-is.

## Controls

WASD move · Shift sprint · Space jump / glider · LMB fire / use · RMB aim · R reload · 1–6 / wheel switch slot · E open / pick up · Q wall · C floor · V ramp · G cone · M map

On phones and tablets (landscape): left thumb moves (push past the edge to sprint), drag anywhere to look, and use the on-screen FIRE / AIM / JUMP / R / build / MAP buttons. Tap hotbar slots to switch.

## Assets

Loaded at runtime (internet needed): the three.js example soldier with Mixamo animations, and CC0 rocks and textures from Poly Haven. Graphics presets are in the main menu: Low (default, for low-spec PCs and phones), Medium, High (PBR materials) and Ultra (native up to 4K, 2K scanned textures with normal maps, sky-lit PBR, reflective water, 4096 shadows, ambient occlusion, bloom and SMAA; downloads about 75 MB of textures and is meant for high-end GPUs).
