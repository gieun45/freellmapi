---
name: blockreel
description: Make a faceless "In this town..." blocky 3D story short from one sentence, with narration, word-timed captions, music and sound, then edit any shot in plain words. Use when the person types /blockreel, asks for an "In this town" video, a blocky or Roblox-style story short, or wants to open the Blockreel studio.
---

# Blockreel: one sentence → finished short

Blockreel turns one idea ("a town where everyone sees your money") into a 30-60 s vertical video:
script → voices → 3D scenes in code → captions → score and sound → timeline, all on this machine.

The CLI is `{{BLOCKREEL}}` (below: `blockreel`).

## 1. Make sure it is installed

Run `blockreel doctor`. If anything is missing, run the installer from the repository
(`video-studio/install.sh`) or the fix it prints. Voice models download once with `blockreel setup`.

## 2. Pick the path

**Studio (default, what the person sees in the reel).** Start it in the background and give the person the link:

```bash
blockreel serve --port 5291   # run in the background; it keeps running
```

Tell them: open http://127.0.0.1:5291 → pick a style → Details (format, 30/45/60 s, topic) →
"Write the script" → edit if they like → "Use this script". When it finishes they can click any
shot on the timeline and type a change ("make it night", "closer on her face", "say 'Nobody noticed.'"),
then Export.

**Chat only (no browser).** If the person just gives you an idea in chat, *you* are the writer:

1. Run `blockreel schema` and read the format and craft rules.
2. Write the story JSON yourself (premise line first, 8-14 shots, a named hero, a turn, a twist in the
   last two lines; vary cameras; 2-4 distinct cast members; ~2.3 spoken words per second). Save it to a file.
3. Render: `blockreel make --story story.json --seconds 45` (add `--draft` for a fast half-resolution
   preview first). It prints the project id and the mp4 path.
4. Look at the result before you hand it over: extract a few stills with
   `ffmpeg -ss <t> -i final.mp4 -frames:v 1 still.jpg` and check framing, captions and that nobody is cut off.
5. Edits: `blockreel edit <project> --shot 4 "make it night and push in"` re-renders only that shot.

You can also let the studio write: `blockreel make --idea "a town where ..."`. It uses the Claude Code
CLI when it can reach it, then an OpenAI-compatible endpoint (`BLOCKREEL_LLM_URL`, for example a local
FreeLLMAPI router), then a built-in offline template.

## Notes

- Output: `~/.blockreel/projects/<id>/final.mp4` (1080×1920, 30 fps, AAC, -14 LUFS) plus `captions.srt`.
- Rendering is CPU-only (headless Chromium + WebGL); a 45 s video takes a few minutes. Use `--draft` while iterating.
- Narration is English (Kokoro voices). Every line is checked by speech recognition; the build notes any
  shot whose words did not come through clearly so you can reword it.
- Everything is original and generated locally: no stock footage, no samples, no third-party branding.
