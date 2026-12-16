# Blockreel Studio

One sentence in, a finished faceless short out. Type `/blockreel` in Claude Code, give it an idea like
*"a town where everyone sees your money"*, and it writes the script, voices it, builds every scene in code,
times the captions to each word, scores it, and hands you a timeline where you can change any shot in plain words.

Everything runs on your machine. No stock footage, no samples, no paid render service, no camera, no animation skills.

```
/blockreel  →  Style  →  Details (format, 30/45/60 s, topic)  →  Script and voice  →  Build  →  Edit  →  Export
```

## What it does

| Step | How |
| --- | --- |
| Script | Claude (Claude Code CLI), any OpenAI-compatible endpoint such as a local FreeLLMAPI router, or a built-in offline template. The writer also *directs*: camera, move, mood, set, cast, actions, overlays and sound cues for every shot. |
| Characters & voices | Blocky 3D cast from the story (outfits, hats, accessories, props). Kokoro TTS voices per character, narrator plus lip-synced lines. |
| Scenes in code | A data-driven three.js engine (`studio/engine/scene.js`) rendered frame by frame in headless Chromium: 4 sets (street, fair plaza, park, room), 6 moods (day, morning, golden, tense, night, gloomy), 25 actions, 11 camera setups, 10 camera moves, crowds that walk/stop/stare/cheer, labels floating over heads, counters, stamps and title cards. Two looks: **Blocktown** and **Toon Blocks** (cel-shaded with outlines). |
| Captions | Speech recognition (sherpa-onnx) gives every word its time; captions pop word by word with key words highlighted. Each line is also checked for intelligibility. |
| Sound | Synthesized score that follows each shot's feel (playful, curious, tense, sad, warm, epic), footsteps, whooshes on cuts, pops, ticks, cash, sirens, crowd, ducked under the voice and normalized to -14 LUFS. |
| Timeline | Shot strip + waveform. Click a shot and type "make it night", "closer on her face", "she should cry" or `say "Nobody noticed."`. Only that shot is re-rendered. |

Formats: 9:16 (1080×1920), 1:1, 16:9 at 30 fps, H.264 + AAC, plus `captions.srt`.

## Install

Needs Python 3.10+, Node.js 18+ and ffmpeg.

```bash
cd video-studio
./install.sh
```

This puts the studio in `~/.blockreel`, downloads the voice and timing models once (about 370 MB), installs
Playwright's Chromium for rendering, and adds the `/blockreel` skill to `~/.claude/skills`.

## Use

In Claude Code: `/blockreel`. Or directly:

```bash
~/.blockreel/bin/blockreel serve --open                     # the studio at http://127.0.0.1:5291
~/.blockreel/bin/blockreel make --idea "a town where nobody can lie" --seconds 45
~/.blockreel/bin/blockreel make --story my_story.json --draft   # render a story you wrote (half-res preview)
~/.blockreel/bin/blockreel edit <project> --shot 4 "make it night and push in"
~/.blockreel/bin/blockreel schema                            # the story format the engine understands
~/.blockreel/bin/blockreel doctor                            # check dependencies
```

### Choosing the writer

1. `claude` on your PATH and signed in → **Claude connected** (uses `claude -p`; set `BLOCKREEL_CLAUDE_MODEL` to pick a model).
2. Otherwise an OpenAI-compatible endpoint: `BLOCKREEL_LLM_URL` (default `http://localhost:3001/v1`, the FreeLLMAPI router in this repo), `BLOCKREEL_LLM_KEY`, `BLOCKREEL_LLM_MODEL` (default `auto`).
3. Otherwise the offline template writer (works, but generic).

Force one with `BLOCKREEL_LLM=claude|openai|offline`. When the studio is driven from a Claude Code chat,
Claude can also write the story JSON itself and render it with `make --story`.

## Performance

Rendering is CPU-only WebGL (SwiftShader), split across up to 4 workers. On a 4-core machine a 40 s video
renders in about 5 minutes at 1080×1920 and about 1.5 minutes as a `--draft`. Set `BLOCKREEL_GPU=1` to let Chromium use your GPU instead. Edits re-render only the shot you changed
unless the spoken line (and so the timing) changed.

## Layout

```
video-studio/
  install.sh  requirements.txt
  skills/blockreel/SKILL.md      the Claude Code skill
  studio/studio.py               CLI (serve, make, edit, schema, setup, doctor)
  studio/server.py               local web studio (stdlib only)
  studio/web/                    studio UI
  studio/engine/                 three.js scene engine + frame renderer
  studio/pipeline/               story schema, writer, edits, voice, timeline, render, audio, build
  tests/                         pytest (no models needed)
```

Fonts: Inter (SIL Open Font License, `studio/engine/fonts/LICENSE-Inter.txt`). three.js: MIT.
Voices: Kokoro-82M (Apache 2.0). Speech recognition: sherpa-onnx zipformer (Apache 2.0).
