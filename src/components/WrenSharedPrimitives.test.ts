import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

async function source(name: string) {
  return readFile(new URL(`./${name}`, import.meta.url), "utf8");
}

test("shared primitives keep routes flat, target-sized, and safe at large text", async () => {
  const [screen, shelf, ledger, listRow, tokens] = await Promise.all([
    source("WrenScreen.tsx"),
    source("WrenActionShelf.tsx"),
    source("WrenLedger.tsx"),
    source("WrenListRow.tsx"),
    readFile(new URL("../design/wren.ts", import.meta.url), "utf8"),
  ]);

  assert.match(screen, /actionShelf\?: ReactNode/u);
  assert.match(screen, /const fixedShelf = actionShelf \?\? footer/u);
  assert.match(
    screen,
    /const hasRouteHeader = !tabRoot && \(onBack !== undefined \|\| headerAction\)/u,
  );
  assert.doesNotMatch(screen, /twoRowRouteHeader|headerActionLargeText/u);
  assert.match(screen, /header: \{[\s\S]*?flexDirection: "row"/u);
  assert.match(screen, /hasRouteHeader && subtitle/u);
  assert.match(screen, /style=\{styles\.routeSubtitle\}/u);
  assert.match(screen, /scroll \? \(/u);
  assert.match(
    screen,
    /tabRoot \? \{ edges: \["top", "left", "right"\] as const \} : \{\}/u,
  );
  assert.match(shelf, /useWrenLargeTextLayout\(\)/u);
  assert.match(shelf, /useWindowDimensions\(\)/u);
  assert.match(shelf, /const stacked = largeText \|\| width < 360/u);
  assert.match(shelf, /flexDirection: "column"/u);
  assert.match(shelf, /const actions = flattenActions\(children\)/u);
  assert.match(shelf, /child\.type === Fragment/u);
  assert.match(shelf, /flattenActions\(child\.props\.children\)/u);
  assert.match(shelf, /actions\.map\(/u);
  assert.match(shelf, /minHeight: wrenTargets\.action/u);
  assert.match(shelf, /action: \{ flex: 1, minHeight: wrenTargets\.action \}/u);
  assert.match(ledger, /Perch's single-card navigation\/data collection/u);
  assert.match(ledger, /export function WrenListSection/u);
  assert.match(ledger, /contentStyle=\{styles\.collection\}/u);
  assert.match(ledger, /<WrenFilmFrame/u);
  assert.doesNotMatch(ledger, /<WrenSunkenWell/u);
  assert.match(ledger, /function flattenRows/u);
  assert.match(ledger, /child\.type === Fragment/u);
  assert.match(ledger, /rowSeparated/u);
  assert.match(ledger, /borderTopWidth: 1/u);
  assert.match(ledger, /readonly flow\?: boolean/u);
  assert.match(ledger, /readonly footer\?: ReactNode/u);
  assert.match(ledger, /accessibilityRole="header"/u);
  assert.match(ledger, /valueRole\?: "text" \| "technical"/u);
  assert.match(ledger, /selectable=\{valueRole === "technical"\}/u);
  assert.match(ledger, /largeText && styles\.valueLargeText/u);
  assert.match(ledger, /valueLargeText: \{ textAlign: "left" \}/u);
  assert.match(listRow, /minHeight: 58/u);
  assert.match(listRow, /rowLargeText:[\s\S]*?minHeight: 64/u);
  assert.match(listRow, /rowLargeText/u);
  assert.match(listRow, /endSlotLargeText/u);
  assert.doesNotMatch(listRow, /trailing: \{[^}]*flex: 1/u);
  assert.match(
    listRow,
    /largeText &&\s*Boolean\(trailing\) &&\s*Boolean\(leading\) &&\s*styles\.endSlotLargeTextLeading/u,
  );
  assert.doesNotMatch(listRow, /endSlotLargeTextChevronOnly/u);
  assert.match(tokens, /export function useWrenLargeTextLayout\(\): boolean/u);
  assert.match(tokens, /return fontScale >= wrenTextScale\.large/u);
  assert.match(tokens, /emphasized: 10,/u);
  assert.doesNotMatch(screen, /titleBird|wrenBirdArtwork/u);
});

test("status, sheets, and non-native review overlays make state and focus explicit", async () => {
  const [notice, state, sheet, focus, review, button] = await Promise.all([
    source("WrenNotice.tsx"),
    source("WrenStateView.tsx"),
    source("WrenSheet.tsx"),
    source("WrenFocus.ts"),
    source("WrenReviewOverlay.tsx"),
    source("WrenButton.tsx"),
  ]);

  assert.match(notice, /"pending" \| "uncertain"/u);
  assert.match(notice, /icon: "pending"/u);
  assert.match(
    notice,
    /accessibilityLiveRegion=\{[\s\S]*tone === "pending" \|\| tone === "success"/u,
  );
  assert.match(state, /\| "pending"[\s\S]*\| "uncertain"[\s\S]*\| "success"/u);
  assert.match(state, /kind === "success"/u);
  assert.match(state, /type WrenStateAction/u);
  assert.match(state, /actionLabel: string; onAction: \(\) => void/u);
  assert.match(sheet, /restoreFocusRef\?: RefObject<unknown>/u);
  assert.match(sheet, /animationType="none"/u);
  assert.match(sheet, /opacity: backdropProgress\.interpolate/u);
  assert.match(sheet, /translateY: sheetProgress\.interpolate/u);
  assert.match(sheet, /largeText && styles\.titleLargeText/u);
  assert.match(
    sheet,
    /titleLargeText:[\s\S]*?flexGrow: 0[\s\S]*?width: "100%"/u,
  );
  assert.match(sheet, /title:[\s\S]*?flexGrow: 1[\s\S]*?flexShrink: 1/u);
  assert.doesNotMatch(sheet, /title: \{[\s\S]*?flex: 1,/u);
  assert.match(sheet, /focusAccessibility\(restoreFocusRef\.current\)/u);
  assert.match(sheet, /const previousAnnouncement = useRef\(announcement\)/u);
  assert.match(
    sheet,
    /const announcementChanged = previousAnnouncement\.current !== announcement/u,
  );
  assert.match(sheet, /!titleChanged && !announcementChanged/u);
  assert.match(sheet, /accessibilityViewIsModal/u);
  assert.match(
    sheet,
    /<SafeAreaProvider initialMetrics=\{initialWindowMetrics\}>/u,
  );
  assert.match(
    sheet,
    /accessible=\{false\}[\s\S]*importantForAccessibility="no"/u,
  );
  assert.match(focus, /AppState\.currentState !== "active"/u);
  assert.match(focus, /cancelAnimationFrame/u);
  assert.match(
    review,
    /Do not use for secret, signature, or native WalletCall authority/u,
  );
  assert.match(review, /presentationStyle="overFullScreen"/u);
  assert.match(
    review,
    /<SafeAreaProvider initialMetrics=\{initialWindowMetrics\}>/u,
  );
  assert.match(review, /reduceMotion \? "none" : "fade"/u);
  assert.match(review, /transparent/u);
  assert.match(review, /accessibilityViewIsModal/u);
  assert.doesNotMatch(review, /announceForAccessibility/u);
  assert.match(review, /<WrenScreen/u);
  assert.doesNotMatch(review, /WrenSheet/u);
  assert.doesNotMatch(review, /wrenBirdArtwork|<Image/u);
  assert.match(review, /confirmDisabled\?: boolean/u);
  assert.match(review, /disabled=\{confirmDisabled\}/u);
  assert.match(review, /kind === "destructive" \? "danger" : "primary"/u);
  assert.match(review, /AppState\.addEventListener\("change"/u);
  assert.match(
    review,
    /if \(nextState !== "active"\) cancelForInactiveApp\(\)/u,
  );
  assert.match(review, /if \(inactiveCancelled\.current\) return/u);
  assert.match(review, /launcherTarget\.current = restoreFocusRef\?\.current/u);
  assert.match(review, /focusAccessibility\(target\)/u);
  assert.match(review, /if \(AppState\.currentState === "active"\)/u);
  assert.match(review, /if \(nextState !== "active"\) return/u);
  assert.match(button, /forwardRef<\s*ComponentRef<typeof Pressable>/u);
  assert.match(button, /ref=\{ref\}/u);
  assert.doesNotMatch(button, /selected\?: boolean/u);
  assert.doesNotMatch(button, />\s*Selected\s*</u);
  assert.match(button, /busyLabel = "Please wait"/u);
  assert.match(button, /busy \? busyLabel : label/u);
  assert.match(button, /<ActivityIndicator/u);
  assert.match(button, /!focused && styles\.hidden/u);
  assert.match(button, /style=\{styles\.iconSlot\}/u);
  assert.match(button, /labelWithIcon/u);
});

test("technical inputs disable text correction without weakening caller input options", async () => {
  const input = await source("WrenInput.tsx");
  assert.match(
    input,
    /valueRole === "technical" \? "none" : props\.autoCapitalize/u,
  );
  assert.match(
    input,
    /valueRole === "technical" \? false : props\.autoCorrect/u,
  );
  assert.match(
    input,
    /valueRole === "technical" \? false : props\.spellCheck/u,
  );
  assert.match(input, /const requestedStyle = StyleSheet\.flatten\(style\)/u);
  assert.match(input, /minHeight: inputMinimumHeight/u);
});
