---
description: Edit video files with ffmpeg, to cut, join, crop, resize, compress, add captions or sound, make a GIF. Use when the user has a video or screen recording to trim, convert, make smaller or tall, or to subtitle.
metadata:
  keywords: "mp4, mov file, mov to, mkv, webm, ffmpeg, subtitle, trim, cut the, crop, gif, clips, this video, my video, the video, screen recording, video smaller, compress the video, compress this video, edit the video, silence from, clip, footage, trim the, slow motion, speed up the video, rotate the video, extract the audio, burn in, vertical video, to vertical, merge the videos, join the videos, join these, blur the face, stabilize, cut out, parts of the video"
---

Commands use ffmpeg. If it is missing, the user has to install it, for example with `brew install ffmpeg`. Never write over the original: every step makes a new file.

1. Look first: `ffprobe -v error -show_entries stream=codec_type,codec_name,width,height,r_frame_rate:format=duration,size -of default=nw=1 in.mp4`. To see what is in it, make a sheet with one picture every 10 seconds and look at it with read_file: `ffmpeg -i in.mp4 -vf "fps=1/10,scale=320:-2,tile=5x4" -frames:v 1 sheet.jpg`.
2. Do all changes in one command where you can, because each new encoding costs quality. End with `-c:v libx264 -crf 20 -pix_fmt yuv420p -c:a aac -b:a 192k -movflags +faststart out.mp4`; below this is END.
   - Cut exactly: `ffmpeg -ss 12.5 -to 40 -i in.mp4 END`. Fast, but only near the time: `-c copy` in place of END.
   - Join files of the same kind: a file `list.txt` with lines `file 'a.mp4'`, then `ffmpeg -f concat -safe 0 -i list.txt -c copy out.mp4`. If they differ, bring each to one size first: `-vf "scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,fps=30,setsar=1" -ar 48000 -ac 2`.
   - Tall for phones, cut from the middle: `-vf "crop=ih*9/16:ih,scale=1080:1920"`. Move the cut to where the action is: `crop=ih*9/16:ih:X:0`.
   - Tall with all of it, on a blurred copy: `-filter_complex "split[a][b];[a]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=30[c];[b]scale=1080:-2[d];[c][d]overlay=0:(H-h)/2"`.
   - Remove silence at the start or parts by time: note the times with `-af silencedetect=n=-35dB:d=0.7 -f null -`, then cut and join.
   - Faster: `-filter_complex "[0:v]setpts=PTS/1.5[v];[0:a]atempo=1.5[a]" -map "[v]" -map "[a]"`.
   - Captions into the picture: write `captions.srt`, then `-vf "subtitles=captions.srt:force_style='FontSize=20,Outline=2,MarginV=30'"`. As a track that can be turned off: `-i captions.srt -c copy -c:s mov_text`.
   - Loudness for the internet: `-af loudnorm=I=-14:TP=-1.5:LRA=11 -ar 48000`. Less noise: `-af "highpass=f=80,afftdn=nf=-25"`.
   - Other sound: `-i voice.mp3 -map 0:v -map 1:a -c:v copy -shortest`.
   - Smaller: a higher crf (28), `-vf scale=1280:-2`. For a size limit: bits a second = size in bits / seconds, minus the sound, with `-b:v` in two passes.
   - GIF: `-vf "fps=12,scale=480:-1:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse"`.
   - One picture: `ffmpeg -ss 5 -i in.mp4 -frames:v 1 cover.jpg`.
3. Check the result with ffprobe (length, size, sound there?) and a new sheet. Look at the pictures around each cut.

You cannot hear. For captions, ask for the spoken words, or use a tool for speech recognition if one is installed, such as whisper; never guess them. Long videos: try with 10 seconds (`-t 10`) first, then run all of it in the background. Tell the user what changed and where the new file is.
