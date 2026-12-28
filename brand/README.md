# Raharness logo and icons

The mark is the Raharness mascot: an octopus in a harness, whose buckle is a lamp.

![Overview of the logos and icons](overview.png)

## Which file to use

| For | Use |
| --- | --- |
| A light page | `svg/logo-on-light.svg` |
| A dark page | `svg/logo-on-dark.svg` |
| A square or tall space | `svg/logo-stacked-on-light.svg`, `svg/logo-stacked-on-dark.svg` |
| One colour only (print, stamps) | `svg/logo-black.svg`, `svg/logo-white.svg`, `svg/mark-black.svg`, `svg/mark-white.svg` |
| The octopus alone | `svg/mark.svg`; below 64 pixels `svg/mark-small.svg` |
| Profile picture | `icons/app-icon-square-1024.png` |
| macOS app | `icons/raharness.icns` |
| macOS app, from macOS 26 on | `icons/raharness-square.icns` |
| Windows program | `icons/raharness.ico` |
| Repository or link preview | `png/social-preview.png` (1280 × 640) |
| Website | everything in `web/` |

Use the SVG files where you can: they stay sharp at any size. `png/` has the same logos as images; the number in a name is its width in pixels.

For a website, copy the files in `web/` to its root and add:

```html
<link rel="icon" href="/favicon.ico" sizes="32x32">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
```

`icon-192.png`, `icon-512.png` and `icon-maskable-512.png` are for the web app manifest.

## Colours

| Colour | Value |
| --- | --- |
| Green (head) | `#18C088` |
| Light green (highlight) | `#54DEAC` |
| Deep green (arms) | `#12A878` |
| Harness | `#103E36` |
| Lamp | `#FDE047` |
| Ink (text on light, dark background) | `#0C201E` |
| Mint white (text on dark, eyes) | `#F0FFF9` |

The lettering is drawn for this logo, so no font is needed.
