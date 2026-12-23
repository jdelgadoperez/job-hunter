// Exits non-zero when better-sqlite3 can't open a database. The installers, updaters and the
// install workflow run this after `npm install`, which can report success without the native
// binary: npm 12 skips install scripts that package.json's `allowScripts` doesn't approve.
//
// It opens a database because `require("better-sqlite3")` alone succeeds without the binary, which
// only loads on first use. Plain JS, so it runs even when tsx can't. Writes to stdout only:
// Windows PowerShell 5.1 can treat a native command's stderr as a fatal error.
try {
  const { default: Database } = await import("better-sqlite3");
  new Database(":memory:").close();
} catch (error) {
  // Node puts the cause of a version mismatch on the second line. The rest is a long path list.
  const message = error instanceof Error ? error.message : String(error);
  const reason = message.split("\n").slice(0, 2).join(" ");
  console.log(`better-sqlite3 can't open a database: ${reason}`);
  process.exitCode = 1;
}
