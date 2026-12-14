// Applies the theme before the first paint (#326), so a light-theme browser
// never flashes dark while the app loads. A plain file, not an inline script:
// the CSP is `script-src 'self'`. Loaded synchronously from <head>.
// The same rule as readInitialPreference in src/theme/ThemeContext.tsx — keep
// the two in step: an explicit "light" / "dark" wins, anything else follows
// the device.
(function () {
  var pref = null;
  try {
    pref = localStorage.getItem("ipmaze.theme");
  } catch (e) {
    /* private mode: follow the device */
  }
  var dark =
    pref === "dark" ||
    (pref !== "light" &&
      !!window.matchMedia &&
      window.matchMedia("(prefers-color-scheme: dark)").matches);
  var root = document.documentElement;
  root.classList.toggle("dark", dark);
  root.classList.toggle("light", !dark);
  // The status bar of the installed app takes this colour (#485): the page
  // background, `--background` in src/styles/globals.css (the stylesheet may
  // not be loaded yet, so the two values are spelled out). ThemeContext keeps
  // it in step from then on.
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", dark ? "#000000" : "#fafafc");
})();
