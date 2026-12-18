// Automatic updates of tabs left open: when a new version counts, and when the page may reload.
import { check, finish } from "./helpers.mjs";
import { mayUpdate, isNewer, QUIET_FOR, FORGOTTEN_AFTER } from "../js/core/updater.js";

const calm = { idle: QUIET_FOR, unsent: false, halfDone: false };
check("a tab nobody is using updates", mayUpdate(calm));
check("a tab being used waits", !mayUpdate({ ...calm, idle: QUIET_FOR - 1 }));
check("an open window or typed text waits", !mayUpdate({ ...calm, halfDone: true }));
check("a window left open for hours doesn't hold it up for ever", mayUpdate({ ...calm, halfDone: true, idle: FORGOTTEN_AFTER }));
check("a change that isn't saved yet always waits", !mayUpdate({ idle: FORGOTTEN_AFTER * 100, unsent: true, halfDone: false }));

const now = 1e12;
check("a later publish is newer", isNewer({ latest: 2000, running: 1000, tried: null, now }));
check("the same version is not", !isNewer({ latest: 1000, running: 1000, tried: null, now }));
check("an older copy from a slow server is not", !isNewer({ latest: 900, running: 1000, tried: null, now }));
check("offline (unknown version) is not", !isNewer({ latest: 0, running: 1000, tried: null, now }));
check("no reload loop when reloading didn't help", !isNewer({ latest: 2000, running: 1000, tried: { version: 2000, at: now - 5000 }, now }));
check("it tries again later", isNewer({ latest: 2000, running: 1000, tried: { version: 2000, at: now - 3600000 }, now }));
check("a still newer version is tried at once", isNewer({ latest: 3000, running: 1000, tried: { version: 2000, at: now - 5000 }, now }));

finish("automatic updates");
