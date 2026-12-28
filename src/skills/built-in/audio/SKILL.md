---
description: Make audio, such as a voice-over, podcast, audiobook, jingle, music or sound effect, or clean up a recording. Use when the user wants something read aloud, spoken, recorded, mixed or converted as sound.
metadata:
  keywords: "audio, podcast, audiobook, voice-over, voiceover, narration, narrate, text to speech, speech file, into speech, read aloud, aloud, jingle, music, song, soundtrack, sound effect, mp3, wav, recording, lullaby, spoken by, spoken, say this, calm voice, a voice, soundscape, melody, listen to, radio ad, noise in the recording, tune, tune for, intro music, sound design, m4a"
---

create_media makes speech, music and sound effects; most models cost money for each call. On a Mac, speech also works for free with the voice of the system.

Speech

1. Write for the ear: short sentences, one thought in each, no brackets or tables. Write numbers, abbreviations and symbols as one says them: "twelve percent", "for example". About 140 words are a minute.
2. Make one short sample first, and let the user choose the voice and the style (such as "calm, warm, a little slow"). Then keep both for all parts.
3. One file for each paragraph or speaker (at most 4,000 characters), numbered: `01-anna.wav`. A mistake then costs one part, not all.
4. Never copy the voice of a real person without their clear yes, and say that the voice was made by AI where it is published.

Podcast or audiobook

1. Outline first: a hook of 20 seconds, what one will learn, three to five parts, one thing to do at the end. For two speakers, give them different jobs, such as one who asks and one who knows. Let them react to each other; nobody recites a list. Facts need sources, which go into the notes.
2. Make the parts, then `episode.json`:
   ```json
   {
     "title": "Pilot",
     "music": "music.mp3",
     "intro": 5,
     "outro": 6,
     "pause": 0.35,
     "parts": [
       { "file": "01-anna.wav", "chapter": "Welcome" },
       { "file": "02-ben.wav", "pause": 0.8 }
     ]
   }
   ```
3. Run `python3 scripts/join_audio.py episode.json episode.mp3` with the full path of the script in this skill's folder. It needs ffmpeg. It cuts silent ends, makes all voices equally loud, lowers the music under them, adds the chapters and sets the loudness: -16 for podcasts; `"loudness": -14` for video and streaming, -19 for audiobooks. The ending can be .mp3, .m4a or .wav.
4. Write the notes: title, two sentences, the chapters with the times that it printed, sources.

Music and effects: describe genre, mood, speed, instruments and what it is for: "slow warm piano, hopeful, no drums, for the end of a film". Never name an artist or a song to copy. An effect is one sound, 1 to 5 seconds.

A recording that exists (never write over it)

- Cleaner and louder: `ffmpeg -i in.wav -af "highpass=f=80,afftdn=nf=-25,acompressor=threshold=-20dB:ratio=3,loudnorm=I=-16:TP=-1.5" -ar 48000 out.wav`
- Without long pauses: `-af "silenceremove=stop_periods=-1:stop_duration=0.8:stop_threshold=-40dB"`
- Cut: `-ss 10 -to 95`. Convert: change the ending of the new file.

You cannot hear. Check length and loudness with `ffprobe` and `ffmpeg -i out.mp3 -af ebur128 -f null -`, say that you did only this, and ask the user to listen to the start, one change of speaker and the end.
