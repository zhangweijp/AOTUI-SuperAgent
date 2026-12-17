// Read-only. Electron must select its storage directory before taking its
// single-instance lock. Only the bundled Node runtime can load Host SQLite.
import { isLegacyDesktopSpace } from './storage/index.mjs';

if (isLegacyDesktopSpace(process.argv[2])) process.stdout.write('legacy-desktop\n');
