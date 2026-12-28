---
description: Make a video or short film from an idea, with script, storyboard, pictures, voice, music and captions. Use when the user wants a video, clip, reel, trailer, explainer, ad or slideshow made.
metadata:
  keywords: "make a video, make a short video, create a video, a video about, video about, video ad, short film, short movie, a movie, a film, ad film, promo video, explainer, trailer, reel, storyboard, animate, animation, trailer for, music video, commercial, clip about, cartoon about, movie about, tiktok video, intro for my channel, video for, slideshow of, second video, minute video, video that"
---

The work is in the script. Clips and pictures cost money, so they come last.

1. Settle: for whom, where it is shown, what one should do after it, and how long. Default: 30 to 60 seconds; wide (1920x1080) for websites and YouTube, tall (1080x1920) for Reels, Shorts and TikTok.
2. Write the script. The first two seconds show the most interesting thing or name the problem. One idea in each scene, one call to action at the end. People speak about 2.3 words a second: 60 words are 26 seconds. Read it for claims that nobody can prove, and take them out.
3. Make a storyboard as a table: scene, what one sees, what is said, words on the screen (at most six), seconds. Scenes last 2 to 6 seconds. Show it to the user, with the number of paid files that it needs, and wait for a yes.
4. Decide on one look and write it down in one sentence: light, colors, lens, mood. Every picture prompt ends with that same sentence. Describe people and products that come back with the same words each time.
5. Make the files in one folder, one at a time, and look at each:
   - The user's own photos and clips come first.
   - Pictures: create_media, kind image, with the shape of the film. No words in them.
   - Moving clips, only where movement matters: kind video, `from` with the picture of that scene as its first frame. Describe one movement and one camera move. A still with a slow camera move is far cheaper and often enough.
   - Voice: kind speech, one file for each scene, so that a scene can be changed alone.
   - Music: kind music, or a file that the user may use. Never take a known song.
6. Write `storyboard.json` next to them:
   ```json
   {
     "size": "1920x1080",
     "music": "music.mp3",
     "captions": "burn",
     "accent": "#FFD166",
     "scenes": [
       { "file": "1.png", "title": "Big words\nSmall words", "seconds": 3 },
       {
         "file": "2.png",
         "voice": "2.wav",
         "text": "What the voice says.",
         "move": "right"
       },
       {
         "file": "3.mp4",
         "voice": "3.wav",
         "text": "...",
         "sound": true,
         "sound_volume": 0.3
       }
     ]
   }
   ```
   For each scene: `move` for stills (in, out, left, right, none), `fit` contain shows all of a picture that has another shape, `from` is where a clip starts. A scene lasts as long as its voice, or `seconds` if that is longer. For all: `fade` (seconds, 0 for hard cuts), `fps`, `music_volume` (0 to 1), `captions` burn, file or none.
7. Run `python3 scripts/make_film.py storyboard.json film.mp4`, with the full path of the script in this skill's folder. It needs ffmpeg. It adds camera moves, fades, titles and captions, lowers the music under the voice, sets the loudness for the internet, and writes captions as .srt. Try it with "size": "640x360" first. Over a minute of film: run it in the background.
8. Look at `film-check.jpg` with read_file: is every title readable, is nothing important cut off or behind the captions? Fix the storyboard and run it again.

If python3 is missing, use the commands of the skill video-editing. If create_media is missing or has no video, say which key it needs, and make the film from stills or the user's files. Tell the user the length, where the files are, what was made by AI, and that you cannot hear it: they should listen once.
