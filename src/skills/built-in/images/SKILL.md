---
description: Make an image or edit a picture, such as a poster, logo, thumbnail, illustration, product photo, icon or banner. Use when the user wants something drawn, designed as a graphic, or a photo changed, resized or converted.
metadata:
  keywords: "image, picture, photo, logo, poster, flyer, banner, icon, thumbnail, illustration, illustrate, drawing, draw a, draw me, sketch, painting, wallpaper, birthday card, greeting card, invitation card, paint a, paint me, portrait, sticker, cartoon, comic, avatar, cover art, book cover, album cover, mockup, background of this, t-shirt design, graphic, heic"
---

1. Choose the way that fits:
   - Exact words, logos, icons, diagrams, posters with text: write SVG or HTML yourself. It is free, sharp at every size and easy to change.
   - Photos, illustrations, textures: create_media, kind image. It costs money for each picture.
   - Both: let create_media make the picture without words, and set the text over it in SVG or HTML.
   - Resize, crop, convert, compress: a command, such as `ffmpeg -i in.png -vf "scale=1200:-2" out.jpg` or `sips` on a Mac.
2. Find out what it is for, where it is shown and in which size. Common ones: 1280x720 video thumbnail, 1200x630 link preview, 1080x1350 post, 1080x1920 story, 1024x1024 app icon, A3 poster 297x420 mm.
3. A good prompt names, in this order: the subject and what it does; the place; the kind of picture (photo, watercolor, flat vector, 3D); light; colors; camera or composition, with free space where text will go; mood. Say what should be there, not what should not. Example: "A baker lifting a tray of dark rye loaves out of a brick oven, small village bakery before sunrise, documentary photo, warm light from the oven, deep blue shadows, 35mm, seen from the side, empty wall on the left for text."
4. Make one, look at it with read_file, and check hands, faces, text, logos and edges. Change one thing in the prompt at a time. For a change to a picture that is nearly right, use `from` with that file instead of starting again. For a series, end every prompt with the same sentence about the style.
5. SVG: set `viewBox`, use at most three colors and two fonts, keep a margin of 5 percent, turn letters of a logo into paths or name a common font. A logo must work in one color and at 32 pixels. A thumbnail needs one face or object and at most four words, readable at the size of a stamp.
6. Look at the result before you show it. To see an SVG or HTML file, serve its folder on 127.0.0.1 and use use_browser with look, if you have it; otherwise say that you have not seen it.

Do not imitate a living artist, a brand's logo, or a real person in a scene that did not happen. Tell the user which pictures were made by AI, and keep the prompts in a text file next to them, so that more can be made in the same style.
