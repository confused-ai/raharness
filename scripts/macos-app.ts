import { cp, rm } from "node:fs/promises";
import { join } from "node:path";
import { $ } from "bun";

/**
 * With a text it shows a notification, which then has our name and icon. Without
 * one, also when the user clicks on a notification, it opens Raharness. The texts
 * come from the environment, so nothing in them can be run.
 */
const SCRIPT = `
on run
	set theText to do shell script "printenv RAHARNESS_NOTE || true"
	if theText is not "" then
		set theTitle to do shell script "printenv RAHARNESS_TITLE || true"
		display notification theText with title theTitle
		delay 1 -- It is lost if the app ends at once.
	else
		set theFile to POSIX path of (path to me) & "Contents/Resources/program"
		do shell script "open -a Terminal \\"$(cat " & quoted form of theFile & ")\\""
	end if
end run
`;

/**
 * Makes the app for macOS, as a program for the terminal has no icon of its own in
 * Spotlight, the Dock and notifications. Only a Mac can make it. The installer adds
 * the file "program" with the place of the command, chooses the icon, and signs it.
 */
export async function makeMacApp(
  folder: string,
  {
    icon,
    squareIcon,
    name,
    version,
  }: { icon: string; squareIcon: string; name: string; version: string },
): Promise<void> {
  const app = join(folder, `${name}.app`);
  const resources = join(app, "Contents", "Resources");
  const plist = join(app, "Contents", "Info.plist");
  await $`osacompile -o ${app} -e ${SCRIPT}`.quiet();

  // The app of osacompile has a general icon, and asks for access to everything.
  const info = (await $`plutil -convert json -o - ${plist}`.json()) as Record<
    string,
    unknown
  >;
  const kept = Object.entries(info).filter(
    ([key]) => !key.endsWith("UsageDescription") && key !== "CFBundleIconName",
  );
  await Bun.write(
    plist,
    JSON.stringify({
      ...Object.fromEntries(kept),
      CFBundleIdentifier: "raharness.app",
      CFBundleName: name,
      CFBundleDisplayName: name,
      CFBundleIconFile: "raharness",
      CFBundleShortVersionString: version,
      CFBundleVersion: version,
      // It ends at once, so it needs no place of its own in the Dock.
      LSUIElement: true,
    }),
  );
  await $`plutil -convert xml1 ${plist}`.quiet();
  for (const file of ["Assets.car", "applet.icns"])
    await rm(join(resources, file), { force: true });
  await cp(icon, join(resources, "raharness.icns"));
  // From macOS 26 on the system rounds icons itself, and puts others on a grey
  // tile.
  await cp(squareIcon, join(resources, "raharness-square.icns"));
}
