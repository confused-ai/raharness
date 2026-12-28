#!/usr/bin/env python3
"""Makes a film from a storyboard: python3 make_film.py storyboard.json film.mp4

Needs only Python 3.9 and ffmpeg. The storyboard is explained in SKILL.md.
"""
import json
import os
import re
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor

FILM = {"size", "fps", "fade", "music", "music_volume", "captions", "accent", "scenes"}
SCENE = {"file", "seconds", "from", "voice", "text", "title", "move", "fit", "sound", "sound_volume"}
IMAGES = (".png", ".jpg", ".jpeg", ".webp", ".bmp")
MOVES = ("in", "out", "left", "right", "none")
# For the scenes, which are written once more with the others.
QUICK = ("-c:v", "libx264", "-crf", "12", "-preset", "ultrafast")
BEFORE_VOICE, AFTER_VOICE = 0.3, 0.6
SOUND = "aformat=sample_rates=48000:channel_layouts=stereo"


def stop(message):
    sys.exit(f"No film was made. {message}")


def run(*command, folder=None):
    done = subprocess.run(command, capture_output=True, text=True, cwd=folder, stdin=subprocess.DEVNULL)
    if done.returncode != 0:
        stop(f"{command[0]} failed:\n" + "\n".join(done.stderr.strip().splitlines()[-8:]))
    return done.stdout


def ffmpeg(*options, folder=None):
    run("ffmpeg", "-hide_banner", "-loglevel", "error", "-y", *options, folder=folder)


def probe(path):
    """The length in seconds, and which kinds of streams a file has."""
    told = json.loads(run("ffprobe", "-v", "error", "-show_entries", "format=duration:stream=codec_type",
                          "-of", "json", path))
    kinds = {stream["codec_type"] for stream in told.get("streams", [])}
    return float(told.get("format", {}).get("duration") or 0), kinds


def number(where, name, default, low, high):
    value = where.get(name, default)
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not low <= value <= high:
        stop(f"'{name}' must be a number from {low} to {high}, not {value!r}.")
    return value


def read(path):
    """The storyboard, with all mistakes found before anything slow starts."""
    try:
        with open(path, encoding="utf-8") as file:
            film = json.load(file)
    except (OSError, ValueError) as error:
        stop(f"The storyboard cannot be read: {error}")
    if not isinstance(film, dict) or not isinstance(film.get("scenes"), list) or not film["scenes"]:
        stop("The storyboard needs 'scenes', a list with at least one scene.")
    base = os.path.dirname(os.path.abspath(path))

    def known(where, names, what):
        unknown = set(where) - names
        if unknown:
            stop(f"{what} has {', '.join(sorted(unknown))}, which is not known. Use: {', '.join(sorted(names))}.")

    def found(name):
        full = os.path.join(base, name)
        if not os.path.isfile(full):
            stop(f"The file {name} does not exist. Paths start at the folder of the storyboard.")
        return full

    known(film, FILM, "The storyboard")
    try:
        width, height = (int(part) for part in film.get("size", "1920x1080").lower().split("x"))
    except (ValueError, AttributeError):
        stop("'size' must be like 1920x1080.")
    if not (64 <= width <= 3840 and 64 <= height <= 3840) or width % 2 or height % 2:
        stop("'size' needs two even numbers from 64 to 3840.")
    film["size"] = (width, height)
    film["fps"] = int(number(film, "fps", 30, 10, 60))
    film["fade"] = number(film, "fade", 0.5, 0, 2)
    film["music_volume"] = number(film, "music_volume", 0.25, 0, 1)
    if film.get("music"):
        film["music"] = found(film["music"])
        if "audio" not in probe(film["music"])[1]:
            stop("The file of 'music' has no sound.")
    if film.setdefault("captions", "burn") not in ("burn", "file", "none"):
        stop("'captions' must be burn, file or none.")
    accent = str(film.get("accent", "#FFD166")).lstrip("#")
    if len(accent) != 6 or any(each not in "0123456789abcdefABCDEF" for each in accent):
        stop("'accent' must be a color like #FFD166.")
    film["accent"] = accent
    start = 0.0
    for at, scene in enumerate(film["scenes"], 1):
        if not isinstance(scene, dict) or not isinstance(scene.get("file"), str):
            stop(f"Scene {at} needs a 'file', which is an image or a video.")
        known(scene, SCENE, f"Scene {at}")
        scene["file"] = found(scene["file"])
        scene["is_image"] = scene["file"].lower().endswith(IMAGES)
        length, kinds = probe(scene["file"])
        if "video" not in kinds:
            stop(f"The file of scene {at} has no picture.")
        if scene.setdefault("move", "in" if at % 2 else "out") not in MOVES:
            stop(f"'move' of scene {at} must be one of: {', '.join(MOVES)}.")
        if scene.setdefault("fit", "cover") not in ("cover", "contain"):
            stop(f"'fit' of scene {at} must be cover or contain.")
        scene["from"] = number(scene, "from", 0, 0, 36000)
        scene["has_sound"] = bool(scene.get("sound")) and "audio" in kinds
        scene["sound_volume"] = number(scene, "sound_volume", 1, 0, 2)
        spoken = 0.0
        if scene.get("voice"):
            scene["voice"] = found(scene["voice"])
            spoken, kinds = probe(scene["voice"])
            if "audio" not in kinds:
                stop(f"The voice of scene {at} has no sound.")
        own = 4.0 if scene["is_image"] else max(0.5, length - scene["from"])
        needed = BEFORE_VOICE + spoken + AFTER_VOICE if spoken else 0
        wanted = number(scene, "seconds", needed or own, 0.5, 600)
        # Nobody is cut off in the middle of a word.
        scene["seconds"], scene["spoken"], scene["start"] = max(wanted, needed), spoken, start
        start += scene["seconds"]
    shortest = min(scene["seconds"] for scene in film["scenes"])
    film["fade"] = min(film["fade"], shortest / 2) if len(film["scenes"]) > 1 else 0
    film["length"] = start
    return film


def clip(film, at, folder, codec):
    """One scene without sound, longer by the time that it fades into the next."""
    scene = film["scenes"][at]
    (width, height), fps = film["size"], film["fps"]
    length = scene["seconds"] + (film["fade"] if at + 1 < len(film["scenes"]) else 0)
    frames = max(1, round(length * fps))
    moves = scene["is_image"] and scene["move"] != "none"
    # Moves are only smooth on a larger picture.
    w, h = (width * 2, height * 2) if moves else (width, height)
    if scene["fit"] == "cover":
        look = f"scale={w}:{h}:force_original_aspect_ratio=increase:flags=lanczos,crop={w}:{h}"
    else:
        look = (f"split[a][b];[a]scale={w}:{h}:force_original_aspect_ratio=increase,crop={w}:{h},"
                f"boxblur={max(2, min(w, h) // 40)}:2,eq=brightness=-0.15[back];"
                f"[b]scale={w}:{h}:force_original_aspect_ratio=decrease:flags=lanczos[front];"
                "[back][front]overlay=(W-w)/2:(H-h)/2")
    if moves:
        done = f"on/{frames}"
        zoom, x = {
            "in": (f"1+0.12*{done}", "(iw-iw/zoom)/2"),
            "out": (f"1.12-0.12*{done}", "(iw-iw/zoom)/2"),
            "left": ("1.12", f"(iw-iw/zoom)*(1-{done})"),
            "right": ("1.12", f"(iw-iw/zoom)*{done}"),
        }[scene["move"]]
        look += (f",zoompan=z='{zoom}':x='{x}':y='(ih-ih/zoom)/2':d={frames}:s={width}x{height}:fps={fps}")
        source = ["-i", scene["file"]]
    elif scene["is_image"]:
        source = ["-loop", "1", "-framerate", str(fps), "-i", scene["file"]]
    else:
        source = ["-ss", str(scene["from"]), "-i", scene["file"]]
        # A clip that is too short stands still at its end.
        look += f",fps={fps},tpad=stop_mode=clone:stop_duration={length}"
    ffmpeg(*source, "-filter_complex", f"[0:v]{look},setsar=1,format=yuv420p[out]", "-map", "[out]",
           "-frames:v", str(frames), "-r", str(fps), *(QUICK if "libx264" in codec else codec), os.path.join(folder, f"{at}.mp4"))


def phrases(text, most):
    """Pieces that can be read at a glance: one sentence, or even parts of it."""
    pieces = []
    for sentence in re.split(r"(?<=[.!?])\s+", text):
        share = len(sentence) / -(-len(sentence) // most)
        piece = ""
        for word in sentence.split():
            if piece and (len(piece) + len(word) / 2 > share or len(piece) + 1 + len(word) > most):
                pieces.append(piece)
                piece = word
            else:
                piece = f"{piece} {word}".strip()
        pieces.append(piece)
    return [piece for piece in pieces if piece]


def captions(film):
    """(start, end, text) of all that is said, by the length of the words."""
    most = 64 if film["size"][0] > film["size"][1] else 34
    said = []
    for scene in film["scenes"]:
        text = " ".join(str(scene.get("text", "")).split())
        if not text:
            continue
        at = scene["start"] + (BEFORE_VOICE if scene["spoken"] else 0.2)
        lasts = scene["spoken"] or scene["seconds"] - 0.4
        pieces = phrases(text, most)
        letters = sum(len(piece) + 6 for piece in pieces)
        for piece in pieces:
            end = at + lasts * (len(piece) + 6) / letters
            said.append((at, end, piece))
            at = end
    return said


def clock(seconds, comma):
    ticks = round(seconds * 1000)
    hours, minutes, whole, rest = ticks // 3600000, ticks // 60000 % 60, ticks // 1000 % 60, ticks % 1000
    if comma:
        return f"{hours:02}:{minutes:02}:{whole:02},{rest:03}"
    return f"{hours}:{minutes:02}:{whole:02}.{rest // 10:02}"


def write_text(film, said, path):
    """Titles and captions, in a form that ffmpeg draws."""
    width, height = film["size"]
    small = min(width, height)
    side, low = round(width * 0.07), round(height * (0.07 if width > height else 0.18))
    accent = film["accent"][4:6] + film["accent"][2:4] + film["accent"][0:2]
    style = ("Style: {},Arial,{},&H00FFFFFF,&H00FFFFFF,&H{},&H{},1,0,0,0,100,100,0,0,1,{},{},{},{},{},{},1\n")
    clean = lambda text: str(text).replace("\\", "/").replace("{", "(").replace("}", ")").replace("\n", "\\N")
    with open(path, "w", encoding="utf-8") as file:
        file.write(f"[Script Info]\nScriptType: v4.00+\nPlayResX: {width}\nPlayResY: {height}\nWrapStyle: 0\n\n"
                   "[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, "
                   "BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, "
                   "Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n")
        file.write(style.format("Caption", round(small * 0.048), "00101010", "90000000",
                                max(2, small // 270), 0, 2, side, side, low))
        file.write(style.format("Title", round(small * 0.1), "40101010", "70000000",
                                max(2, small // 360), max(2, small // 270), 4, side, side, 0))
        file.write("\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n")
        line = "Dialogue: 0,{},{},{},,0,0,0,,{}\n"
        for scene in film["scenes"]:
            if scene.get("title"):
                first, *more = clean(scene["title"]).split("\\N")
                rest = "".join(f"\\N{{\\fs{round(small * 0.05)}\\c&H{accent}&}}{each}" for each in more)
                file.write(line.format(clock(scene["start"] + 0.3, False),
                                       clock(scene["start"] + scene["seconds"] - 0.1, False),
                                       "Title", f"{{\\fad(400,300)}}{first}{rest}"))
        if film["captions"] == "burn":
            for start, end, text in said:
                file.write(line.format(clock(start, False), clock(end, False), "Caption", clean(text)))


def sound(film, first):
    """The inputs and filters for all that is heard. `first` is the next input."""
    inputs, filters, voices = [], [], []
    for scene in film["scenes"]:
        parts = []
        if scene["spoken"]:
            parts.append((["-i", scene["voice"]], "", scene["start"] + BEFORE_VOICE))
        if scene["has_sound"]:
            cut = f"atrim=duration={scene['seconds']},volume={scene['sound_volume']},"
            parts.append((["-ss", str(scene["from"]), "-i", scene["file"]], cut, scene["start"]))
        for source, change, start in parts:
            name = f"v{len(voices)}"
            filters.append(f"[{first + len(voices)}:a:0]{change}{SOUND},adelay={round(start * 1000)}:all=1[{name}]")
            inputs += source
            voices.append(f"[{name}]")
    length = film["length"]
    whole = f"apad,atrim=duration={length}"
    if voices:
        filters.append(f"{''.join(voices)}amix=inputs={len(voices)}:normalize=0,{whole}[said]")
    if film.get("music"):
        inputs += ["-stream_loop", "-1", "-i", film["music"]]
        ends = max(0, length - 2)
        filters.append(f"[{first + len(voices)}:a:0]{SOUND},atrim=duration={length},"
                       f"volume={film['music_volume'] if voices else 1},"
                       f"afade=t=in:d=1,afade=t=out:st={ends}:d={length - ends}[music]")
        if voices:
            filters += ["[said]asplit[said1][said2]",
                        "[music][said2]sidechaincompress=threshold=0.03:ratio=6:attack=80:release=600[low]",
                        "[said1][low]amix=inputs=2:normalize=0[mix]"]
    mixed = "[mix]" if voices and film.get("music") else "[said]" if voices else "[music]"
    if inputs:
        filters.append(f"{mixed}loudnorm=I=-14:TP=-1.5:LRA=11,{SOUND}[heard]")
    return inputs, filters


def main():
    if len(sys.argv) != 3 or not sys.argv[2].lower().endswith(".mp4"):
        stop("Use: python3 make_film.py storyboard.json film.mp4")
    target = os.path.abspath(sys.argv[2])
    if not os.path.isdir(os.path.dirname(target)):
        stop("The folder of the film does not exist.")
    try:
        encoders = run("ffmpeg", "-hide_banner", "-encoders")
        drawing = " ass " in run("ffmpeg", "-hide_banner", "-filters")
    except FileNotFoundError:
        stop("ffmpeg is not installed. The user can install it, for example with: brew install ffmpeg")
    film = read(sys.argv[1])
    if " libx264 " in encoders:
        codec = ["-c:v", "libx264", "-crf", "18", "-preset", "medium"]
    else:
        other = next((each for each in ("h264_videotoolbox", "libopenh264") if f" {each} " in encoders), "mpeg4")
        codec = ["-c:v", other, "-b:v", "10M"]
    said = captions(film)
    scenes, fade = film["scenes"], film["fade"]
    with tempfile.TemporaryDirectory(prefix=".film-", dir=os.path.dirname(target)) as folder:
        with ThreadPoolExecutor(max(1, min(3, (os.cpu_count() or 2) // 3))) as pool:
            list(pool.map(lambda at: clip(film, at, folder, codec), range(len(scenes))))
        inputs = [part for at in range(len(scenes)) for part in ("-i", f"{at}.mp4")]
        filters, last = [], "[0:v]"
        for at in range(1, len(scenes)):
            step = (f"xfade=transition=fade:duration={fade}:offset={scenes[at]['start']}" if fade
                    else "concat=n=2:v=1:a=0")
            filters.append(f"{last}[{at}:v]{step}[x{at}]")
            last = f"[x{at}]"
        needs_text = any(scene.get("title") for scene in scenes) or (said and film["captions"] == "burn")
        draws = "null"
        if needs_text and drawing:
            write_text(film, said, os.path.join(folder, "text.ass"))
            draws = "ass=text.ass"
        filters.append(f"{last}{draws},format=yuv420p[seen]")
        heard, more = sound(film, len(scenes))
        maps = ["-map", "[seen]"] + (["-map", "[heard]", "-c:a", "aac", "-b:a", "192k"] if heard else [])
        made = os.path.join(folder, "film.mp4")
        ffmpeg(*inputs, *heard, "-filter_complex", ";".join(filters + more), *maps, *codec,
               "-t", str(film["length"]), "-movflags", "+faststart", made, folder=folder)
        length, kinds = probe(made)
        # One picture of each scene, to look at.
        sheet = os.path.splitext(target)[0] + "-check.jpg"
        columns = min(4, len(scenes))
        rows = -(-len(scenes) // columns)
        for at, scene in enumerate(scenes):
            ffmpeg("-ss", str(scene["start"] + scene["seconds"] * 0.6), "-i", made, "-frames:v", "1",
                   "-vf", "scale=480:-2", os.path.join(folder, f"look{at:04}.png"))
        ffmpeg("-i", os.path.join(folder, "look%04d.png"), "-vf", f"tile={columns}x{rows}:padding=6",
               "-frames:v", "1", "-update", "1", sheet)
        os.replace(made, target)
    if said and film["captions"] != "none":
        with open(os.path.splitext(target)[0] + ".srt", "w", encoding="utf-8") as file:
            for at, (start, end, text) in enumerate(said, 1):
                file.write(f"{at}\n{clock(start, True)} --> {clock(end, True)}\n{text}\n\n")
    for at, scene in enumerate(scenes, 1):
        print(f"Scene {at}: {scene['start']:.1f} s to {scene['start'] + scene['seconds']:.1f} s, "
              f"{os.path.basename(scene['file'])}")
    print(f"{sys.argv[2]}: {length:.1f} s, {film['size'][0]}x{film['size'][1]}, "
          f"{'with' if 'audio' in kinds else 'without'} sound.")
    if needs_text and not drawing:
        print("This ffmpeg cannot draw text, so titles are missing and captions are only in the .srt file.")
    print(f"Look at {os.path.relpath(sheet)}: it has one picture of each scene.")


main()
