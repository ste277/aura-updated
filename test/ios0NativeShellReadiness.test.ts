/**
 * AURA-IOS-0 -- native iOS shell hygiene (release readiness, no signing):
 *  - every Capacitor plugin the web app calls natively is in the Podfile/lock
 *    (App, Geolocation, LocalNotifications were missing since #6);
 *  - Info.plist carries the location usage string (without it iOS terminates
 *    the app on the first location request) and no 32-bit armv7 requirement;
 *  - a Release build refuses a non-HTTPS server.url (the iOS counterpart of
 *    Android's verifyReleaseServerConfig). The guard script itself is
 *    exercised where /usr/bin/plutil exists (macOS); elsewhere it is checked
 *    statically.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';

let failures = 0;
function check(label: string, ok: boolean, note: unknown = '') {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${!ok && note !== '' ? ' -- ' + JSON.stringify(note).slice(0, 300) : ''}`);
  if (!ok) failures++;
}
const root = path.join(__dirname, '..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');

const pkg = JSON.parse(read('apps/web/package.json'));
const podfile = read('apps/web/ios/App/Podfile');
const lock = read('apps/web/ios/App/Podfile.lock');
const plist = read('apps/web/ios/App/App/Info.plist');
const pbx = read('apps/web/ios/App/App.xcodeproj/project.pbxproj');

// 1. Plugins
const PLUGIN_PODS: Record<string, string> = {
  '@capacitor/app': 'CapacitorApp',
  '@capacitor/geolocation': 'CapacitorGeolocation',
  '@capacitor/haptics': 'CapacitorHaptics',
  '@capacitor/local-notifications': 'CapacitorLocalNotifications',
};
for (const [npm, pod] of Object.entries(PLUGIN_PODS)) {
  check(`P1 ${npm} is a dependency and its pod ${pod} is in the Podfile with the standard relative path`, Boolean(pkg.dependencies?.[npm]) && podfile.includes(`pod '${pod}', :path => '../../node_modules/${npm}'`));
  check(`P2 ${pod} is resolved in Podfile.lock`, new RegExp(`^  - ${pod} \\(`, 'm').test(lock) && lock.includes(`${pod}:\n    :path: "../../node_modules/${npm}"`));
}
check('P3 no machine-specific paths in the Podfile or lock', !/worktrees|home-fix|\/Users\//.test(podfile + lock));

// 2. Info.plist
check('I1 the location usage string is present (iOS terminates the app without it)', /<key>NSLocationWhenInUseUsageDescription<\/key>\s*<string>[^<]{20,}<\/string>/.test(plist));
check('I2 no Always/background location key is requested', !/NSLocationAlwaysAndWhenInUseUsageDescription|NSLocationAlwaysUsageDescription|UIBackgroundModes/.test(plist));
check('I3 the 32-bit armv7 requirement is gone (arm64)', !plist.includes('<string>armv7</string>') && /UIRequiredDeviceCapabilities<\/key>\s*<array>\s*<string>arm64<\/string>/.test(plist));
check('I4 no camera or photo usage strings while the Palm scanner stays development-only', !/NSCameraUsageDescription|NSPhotoLibraryUsageDescription/.test(plist));

// 3. Release HTTPS guard
const at = pbx.indexOf('name = "AURA: Release requires an HTTPS server URL";');
const block = at >= 0 ? pbx.slice(at) : '';
const m = /shellScript = "((?:[^"\\]|\\.)*)";/.exec(block);
const script = m ? JSON.parse(`"${m[1]}"`) as string : '';
check('G1 the App target has the Release HTTPS guard build phase', at >= 0 && /isa = PBXShellScriptBuildPhase;/.test(pbx.slice(Math.max(0, at - 400), at + 50)) && script.length > 0);
check('G2 the guard runs before the app\'s other build phases (fails early)', (() => {
  const t = /buildPhases = \(\s*([0-9A-F]{24}) \/\* AURA: Release requires an HTTPS server URL \*\//.exec(pbx);
  return Boolean(t);
})());
check('G3 the guard applies to Release only and requires https://', /\[ "\$\{CONFIGURATION\}" = "Release" \]/.test(script) && /https:\/\/\*\) ;;/.test(script) && /exit 1/.test(script));

if (fs.existsSync('/usr/bin/plutil')) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ios0-'));
  fs.mkdirSync(path.join(dir, 'App'));
  const scriptFile = path.join(dir, 'guard.sh');
  fs.writeFileSync(scriptFile, script);
  const run = (configuration: string, url: string | null) => {
    const cfg = path.join(dir, 'App', 'capacitor.config.json');
    if (url === null) fs.rmSync(cfg, { force: true });
    else fs.writeFileSync(cfg, JSON.stringify({ server: { url } }));
    return spawnSync('/bin/sh', [scriptFile], { env: { ...process.env, CONFIGURATION: configuration, SRCROOT: dir }, encoding: 'utf8' }).status;
  };
  check('G4 Release with an https:// server.url builds', run('Release', 'https://aura.example.com') === 0);
  check('G5 Release with an http:// server.url fails', run('Release', 'http://localhost:3000') === 1);
  check('G6 Release with no generated config fails', run('Release', null) === 1);
  check('G7 Debug builds are unaffected (simulator dev server)', run('Debug', 'http://localhost:3000') === 0 && run('Debug', null) === 0);
  fs.rmSync(dir, { recursive: true, force: true });
} else {
  console.log('SKIP G4-G7 (no /usr/bin/plutil on this platform; the guard runs only in Xcode builds on macOS)');
}

console.log(failures === 0 ? '\nALL IOS-0 CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
if (failures > 0) process.exit(1);
