#!/usr/bin/env python3
"""Joins spoken parts, with music under them: python3 join_audio.py episode.json episode.mp3

Needs only Python 3.9 and ffmpeg. The episode file is explained in SKILL.md.
"""
import json
import os
import subprocess
import sys
import tempfile

EPISODE = {"parts", "pause", "music", "music_volume", "intro", "outro", "loudness", "title"}
PART = {"file", "pause", "volume", "chapter"}
CODECS = {
    ".mp3": ["-c:a", "libmp3lame", "-b:a", "160k"],
    ".m4a": ["-c:a", "aac", "-b:a", "160k"],
    ".wav": ["-c:a", "pcm_s16le"],
}
FORM = "aformat=sample_rates=48000:channel_layouts=stereo"


def stop(message):
    sys.exit(f"Nothing was made. {message}")


def run(*command):
    done = subprocess.run(command, capture_output=True, text=True, stdin=subprocess.DEVNULL)
    if done.returncode != 0:
        stop(f"{command[0]} failed:\n" + "\n".join(done.stderr.strip().splitlines()[-8:]))
    return done.stdout


def ffmpeg(*options):
    run("ffmpeg", "-hide_banner", "-loglevel", "error", "-y", *options)


def length_of(path):
    told = run("ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=index:format=duration",
               "-of", "json", path)
    told = json.loads(told)
    if not told.get("streams"):
        stop(f"{os.path.basename(path)} has no sound.")
    return float(told["format"]["duration"])


def number(where, name, default, low, high):
    value = where.get(name, default)
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not low <= value <= high:
        stop(f"'{name}' must be a number from {low} to {high}, not {value!r}.")
    return value


def clock(seconds):
    whole = int(seconds)
    return f"{whole // 3600}:{whole // 60 % 60:02}:{whole % 60:02}"


def main():
    end = os.path.splitext(sys.argv[2])[1].lower() if len(sys.argv) == 3 else ""
    if end not in CODECS:
        stop("Use: python3 join_audio.py episode.json episode.mp3 (or .m4a, .wav)")
    target = os.path.abspath(sys.argv[2])
    try:
        run("ffmpeg", "-version")
        with open(sys.argv[1], encoding="utf-8") as file:
            episode = json.load(file)
    except FileNotFoundError as error:
        stop("ffmpeg is not installed." if error.filename == "ffmpeg" else f"There is no file {sys.argv[1]}.")
    except ValueError as error:
        stop(f"The episode file cannot be read: {error}")
    parts = episode.get("parts") if isinstance(episode, dict) else None
    if not isinstance(parts, list) or not parts:
        stop("The episode needs 'parts', a list with at least one part.")
    base = os.path.dirname(os.path.abspath(sys.argv[1]))

    def found(name):
        full = os.path.join(base, str(name))
        if not os.path.isfile(full):
            stop(f"The file {name} does not exist. Paths start at the folder of the episode file.")
        return full

    for what, where, names in [("The episode", episode, EPISODE)] + [
        (f"Part {at}", part, PART) for at, part in enumerate(parts, 1)
    ]:
        if not isinstance(where, dict) or set(where) - names:
            stop(f"{what} may only have: {', '.join(sorted(names))}.")
    pause = number(episode, "pause", 0.35, 0, 10)
    loudness = number(episode, "loudness", -16, -30, -9)
    music = found(episode["music"]) if episode.get("music") else None
    intro = number(episode, "intro", 5 if music else 0, 0, 60)
    outro = number(episode, "outro", 6 if music else 0.5, 0, 60)
    volume = number(episode, "music_volume", 0.15, 0, 1)
    if music:
        length_of(music)

    at, chapters = intro, []
    with tempfile.TemporaryDirectory(prefix=".audio-", dir=os.path.dirname(target)) as folder:
        pieces = []
        for index, part in enumerate(parts):
            source = found(part.get("file"))
            length_of(source)
            after = number(part, "pause", pause, 0, 10) if index + 1 < len(parts) else 0
            piece = os.path.join(folder, f"{index}.wav")
            # Every voice gets as loud as the others, without its silent ends.
            ends = "silenceremove=start_periods=1:start_threshold=-50dB:start_silence=0.05"
            ffmpeg("-i", source, "-map", "0:a:0", "-af",
                   f"{FORM},{ends},areverse,{ends},areverse,loudnorm=I=-18:TP=-2:LRA=11,"
                   f"volume={number(part, 'volume', 1, 0, 3)},{FORM},apad=pad_dur={after}",
                   "-c:a", "pcm_s16le", piece)
            if part.get("chapter"):
                chapters.append((at if chapters else 0, str(part["chapter"])))
            at += length_of(piece)
            pieces.append(piece)
        listed = os.path.join(folder, "list.txt")
        with open(listed, "w", encoding="utf-8") as file:
            file.writelines(f"file '{os.path.basename(piece)}'\n" for piece in pieces)
        whole = at + outro
        voice = f"[0:a]adelay={round(intro * 1000)}:all=1,apad,atrim=duration={whole}"
        inputs, filters = ["-f", "concat", "-i", listed], f"{voice}[mix]"
        if music:
            inputs += ["-stream_loop", "-1", "-i", music]
            # Loud alone, quiet under the voice, and slowly gone at the end.
            ends = max(0, whole - min(outro, 5))
            level = (f"if(lt(t,{intro - 1}),1,if(lt(t,{intro + 1}),1-(1-{volume})*(t-{intro - 1})/2,"
                     f"if(lt(t,{at}),{volume},min(0.8,{volume}+(t-{at})*0.4))))")
            filters = (f"{voice}[voice];[1:a:0]{FORM},atrim=duration={whole},loudnorm=I=-20:TP=-3,{FORM},"
                       f"volume='{level}':eval=frame,afade=t=in:d=0.5,afade=t=out:st={ends}:d={whole - ends}[music];"
                       "[voice][music]amix=inputs=2:normalize=0[mix]")
        filters += f";[mix]loudnorm=I={loudness}:TP=-1.5:LRA=11,{FORM}[out]"
        details = os.path.join(folder, "details.txt")
        clean = lambda text: "".join("\\" + each if each in "=;#\\\n" else each for each in str(text))
        with open(details, "w", encoding="utf-8") as file:
            file.write(f";FFMETADATA1\ntitle={clean(episode.get('title', ''))}\n")
            for index, (start, name) in enumerate(chapters):
                until = chapters[index + 1][0] if index + 1 < len(chapters) else whole
                file.write(f"[CHAPTER]\nTIMEBASE=1/1000\nSTART={round(start * 1000)}\nEND={round(until * 1000)}\n"
                           f"title={clean(name)}\n")
        made = os.path.join(folder, f"made{end}")
        ffmpeg(*inputs, "-i", details, "-filter_complex", filters, "-map", "[out]",
               "-map_metadata", str(2 if music else 1), "-t", str(whole), *CODECS[end], made)
        length = length_of(made)
        os.replace(made, target)
    for start, name in chapters:
        print(f"{clock(start)} {name}")
    print(f"{sys.argv[2]}: {clock(length)} ({length:.1f} s), {len(parts)} parts, {loudness} LUFS.")


main()
