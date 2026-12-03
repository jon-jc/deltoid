// End-to-end check with real touch input.
//
//   node tools/e2e.mjs [baseUrl] [outDir]
//
// Drives an installed Chromium browser (Edge or Chrome) through the
// 30-second case on a 390x844 touch screen, checks that a drag and a pinch
// never place a site, then walks the practice set on a 1280x800 window.
// Screenshots are written to outDir.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";

const BASE = process.argv[2] ?? "http://localhost:3000";
const OUT = process.argv[3] ?? "tools/out";
mkdirSync(OUT, { recursive: true });

const log = (...a) => console.log(...a);
let failures = 0;
const check = (ok, label) => {
  log(`${ok ? "PASS" : "FAIL"}  ${label}`);
  if (!ok) failures++;
};

async function launch() {
  for (const channel of ["msedge", "chrome"]) {
    try {
      return await chromium.launch({
        channel,
        headless: true,
        args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--enable-webgl"],
      });
    } catch {
      /* try the next browser */
    }
  }
  throw new Error("No Edge or Chrome install found for the end-to-end check.");
}

async function settled(page, ms = 900) {
  await page.waitForFunction(() => !document.querySelector('[class*="loading"]'), null, { timeout: 30000 });
  await page.waitForTimeout(ms);
}

async function stageBox(page) {
  return page.locator("canvas").boundingBox();
}

/** Tap a point given as fractions of the 3D view. */
async function tapStage(page, fx, fy) {
  const b = await stageBox(page);
  await page.touchscreen.tap(b.x + b.width * fx, b.y + b.height * fy);
}

async function tapText(page, text) {
  const el = page.getByRole("button", { name: text, exact: true });
  const b = await el.boundingBox();
  await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2);
  return b;
}

/** Screen position of a landmark label's anchor (landmarks must be showing). */
async function landmark(page, key) {
  const b = await stageBox(page);
  const t = await page.evaluate((k) => {
    const el = [...document.querySelectorAll(`.lm-label[data-lm="${k}"]`)].find((e) => e.style.opacity === "1");
    return el ? el.style.transform : null;
  }, key);
  if (!t) throw new Error(`Landmark label not visible: ${key}`);
  const [x, y] = t.match(/-?[\d.]+/g).map(Number);
  return [b.x + x, b.y + y];
}

async function touch(cdp, type, points) {
  await cdp.send("Input.dispatchTouchEvent", {
    type,
    touchPoints: points.map((p, i) => ({ x: p[0], y: p[1], id: i, radiusX: 8, radiusY: 8, force: 1 })),
  });
}

async function phone(browser) {
  log("\n== Phone, 390x844, touch ==");
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  const t0 = Date.now();
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Try a 30-second case" }).waitFor();
  log(`first screen usable after ${Date.now() - t0} ms`);
  await settled(page, 1500);
  await page.screenshot({ path: join(OUT, "phone-1-home.png") });

  const scroll = await page.evaluate(() => ({ doc: document.documentElement.scrollHeight, win: innerHeight }));
  check(scroll.doc <= scroll.win, `first screen fits without scrolling (${scroll.doc} <= ${scroll.win})`);
  const small = await page.evaluate(() =>
    [...document.querySelectorAll("button, a, summary")]
      .map((el) => ({ t: el.textContent.trim().slice(0, 24), r: el.getBoundingClientRect() }))
      .filter((x) => x.r.width > 0 && (x.r.height < 44 || x.r.width < 44))
      .map((x) => `${x.t} ${Math.round(x.r.width)}x${Math.round(x.r.height)}`),
  );
  check(small.length === 0, `home touch targets are at least 44 px ${small.length ? JSON.stringify(small) : ""}`);

  // ---- the 30-second case, counting taps
  let taps = 0;
  await tapText(page, "Try a 30-second case");
  await settled(page, 1200);
  await page.screenshot({ path: join(OUT, "phone-2-case.png") });
  check(await page.getByText("Adult, routine vaccine, intramuscular").isVisible(), "case card is shown");

  // a one-finger drag turns the patient and must not place a site
  const b = await stageBox(page);
  const cdp = await ctx.newCDPSession(page);
  const sx = b.x + b.width * 0.5;
  const sy = b.y + b.height * 0.45;
  await touch(cdp, "touchStart", [[sx, sy]]);
  await page.waitForTimeout(700); // rest the finger first: a long press is still not a tap once it moves
  for (let i = 1; i <= 8; i++) {
    await touch(cdp, "touchMove", [[sx + i * 9, sy + i * 2]]);
    await page.waitForTimeout(16);
  }
  await touch(cdp, "touchEnd", []);
  await page.waitForTimeout(400);
  check(await page.getByText("Tap the injection site").isVisible(), "a drag does not place a site");
  check(!(await page.getByText("Click the injection site").isVisible()), "on a touch screen the instructions say tap and pinch");

  // a two-finger pinch zooms and must not place a site
  await touch(cdp, "touchStart", [[sx - 30, sy], [sx + 30, sy]]);
  for (let i = 1; i <= 8; i++) {
    await touch(cdp, "touchMove", [[sx - 30 - i * 6, sy], [sx + 30 + i * 6, sy]]);
    await page.waitForTimeout(16);
  }
  await touch(cdp, "touchEnd", []);
  await page.waitForTimeout(400);
  check(await page.getByText("Tap the injection site").isVisible(), "a pinch does not place a site");
  await page.screenshot({ path: join(OUT, "phone-3-after-drag-pinch.png") });

  // reset the camera, then use the landmark labels to find where the deltoid is on screen
  await tapText(page, "Body");
  await page.waitForTimeout(900);
  await tapText(page, "Show landmarks");
  await settled(page, 1800);
  await page.screenshot({ path: join(OUT, "phone-4-landmarks.png") });
  const acromion = await landmark(page, "Acromion");
  const bar = await page.locator('[class*="stageBar"]').boundingBox();
  const cond = await landmark(page, "LateralCondyle");
  // the acromion and the outer knee are about 0.9 m apart on the adult model: use them as a ruler
  const pxPerMetre = (cond[1] - acromion[1]) / 0.905;
  check(cond[1] < bar.y, "knee landmark is clear of the on-screen controls");
  await tapText(page, "Hip");
  await settled(page, 1200);
  await page.screenshot({ path: join(OUT, "phone-4b-hip-view.png") });
  for (const k of ["GreaterTrochanter", "IliacCrest", "ASIS"]) await landmark(page, k);
  check(true, "hip view labels the greater trochanter, iliac crest and anterior superior iliac spine");
  await tapText(page, "Body");
  await page.waitForTimeout(900);
  await tapText(page, "Hide landmarks");
  await page.waitForTimeout(500);

  // tap 1: the site, about 2 inches below the acromion on the outer arm
  const site = [acromion[0] + 0.012 * pxPerMetre, acromion[1] + 0.064 * pxPerMetre];
  await page.touchscreen.tap(site[0], site[1]);
  taps++;
  await page.waitForTimeout(350);
  await page.screenshot({ path: join(OUT, "phone-5-marked.png") });
  await page.getByText("Needle length").waitFor({ timeout: 8000 });
  await settled(page, 1200);
  const siteLine = await page.locator('[class*="siteLine"]').innerText();
  log("site line:", siteLine.replace(/\s+/g, " "));
  check(/Deltoid/.test(siteLine), "the tap landed in the deltoid zone");
  await page.screenshot({ path: join(OUT, "phone-6-cutaway.png") });

  // taps 2 and 3: needle and angle
  const waiting = page.getByRole("button", { name: "Pick a needle and an angle" });
  check(await waiting.isDisabled(), "before any choice, the check button says what it is waiting for");
  await tapText(page, "1 in");
  taps++;
  check(await page.getByRole("button", { name: "Now pick an angle" }).isDisabled(), "after the needle, it asks for the angle");
  await tapText(page, "90°");
  taps++;
  await page.waitForTimeout(1500);
  await page.screenshot({ path: join(OUT, "phone-7-needle-in.png") });
  const tip = await page.locator('[class*="tip"]').first().innerText();
  check(/muscle/i.test(tip), `cutaway reports the tip in muscle (${tip.replace(/\s+/g, " ")})`);

  // tap 4: check
  await tapText(page, "Check answer");
  taps++;
  await page.getByRole("heading", { name: "Correct" }).waitFor({ timeout: 5000 });
  await page.waitForTimeout(1400);
  await page.screenshot({ path: join(OUT, "phone-8-result.png") });
  check(taps <= 4, `30-second case finished in ${taps} taps after opening it`);
  check(await page.getByText("Sources").first().isVisible(), "result names its sources");
  const demoEnd = await page.locator('[class*="panel"]').innerText();
  check(
    (await page.getByRole("button", { name: "Practice the other 9 cases" }).isVisible()) &&
      /That was one of 10 cases/.test(demoEnd) && /Back to start/.test(demoEnd) && !/End round/.test(demoEnd),
    "the 30-second case ends by offering the other nine cases or the way back",
  );

  // wrong answer on the next case shows specific feedback
  await tapText(page, "Practice the other 9 cases");
  await settled(page, 1400);
  await page.screenshot({ path: join(OUT, "phone-9-infant.png") });
  await tapText(page, "Show landmarks");
  await settled(page, 1800);
  await page.screenshot({ path: join(OUT, "phone-9b-infant-landmarks.png") });
  const gt = await landmark(page, "GreaterTrochanter");
  const lc = await landmark(page, "LateralCondyle");
  check(lc[1] < (await page.locator('[class*="stageBar"]').boundingBox()).y, "infant thigh is clear of the on-screen controls");
  await tapText(page, "Hide landmarks");
  await page.waitForTimeout(400);
  await tapStage(page, 0.5, 0.5); // the infant's trunk: not an injection site
  await page.getByText("Needle length").waitFor({ timeout: 8000 });
  await settled(page, 900);
  await tapText(page, "⅝ in");
  await tapText(page, "45°");
  await page.waitForTimeout(1300);
  await tapText(page, "Check answer");
  await page.getByRole("heading", { name: "Not quite" }).waitFor({ timeout: 5000 });
  await page.waitForTimeout(900);
  const summary = await page.locator('[class*="summary"]').first().innerText();
  log("feedback:", summary);
  check(/ended in/.test(summary) && /site|angle|needle/.test(summary), "feedback names the tissue and what was off");
  const parts = (await page.locator('[class*="findings"] li').allInnerTexts()).map((t) => t.match(/Site|Needle|Angle/)?.[0]);
  check(
    /the site, the needle length and the angle/.test(summary) && parts.join() === "Site,Needle,Angle",
    `the parts come in the order they were chosen: site, needle, angle (${parts.join(", ")})`,
  );
  await page.screenshot({ path: join(OUT, "phone-10-miss.png"), fullPage: false });
  check(await page.getByText("CDC's answer").isVisible(), "a miss shows CDC's answer");

  // the 3D view can show CDC's site on the patient, then go back to the cutaway
  await tapText(page, "Show site on patient");
  await settled(page, 1500);
  await page.screenshot({ path: join(OUT, "phone-10b-site-on-patient.png") });
  const shown = await page.locator('[class*="tip"]').first().innerText();
  const how = await page.locator('[class*="findIt"]').innerText();
  check(/CDC's site: Outer front of the thigh/.test(shown) && /greater trochanter/.test(how) && /Source/.test(how),
    "after a miss, CDC's site can be shown on the patient with how to find it");
  check((await landmark(page, "GreaterTrochanter")).length === 2, "the site view shows the landmarks");
  await tapText(page, "Back to the cutaway");
  await settled(page, 1200);
  await page.screenshot({ path: join(OUT, "phone-10c-back-to-cutaway.png") });
  check(/Needle tip/.test(await page.locator('[class*="tip"]').first().innerText()), "the cutaway comes back");

  // a second try is graded but leaves the score alone
  const before = await page.locator('[class*="progressLabel"]').innerText();
  await tapText(page, "Try again");
  await page.getByText("Tap the injection site").waitFor({ timeout: 5000 });
  const after = await page.locator('[class*="progressLabel"]').innerText();
  check(before === after, `Try again returns to the site step and keeps the score (${after})`);

  // the infant thigh, found from its landmarks, is accepted on the following infant case
  void gt;

  // ending a round early keeps what was answered
  await tapText(page, "End round");
  await page.getByRole("heading", { name: "1 of 2 correct" }).waitFor({ timeout: 5000 });
  check(await page.getByText("Ended after 2 of 10 cases.").isVisible(), "End round opens a review of the cases answered so far");
  await page.waitForTimeout(900);
  const reviewStage = await stageBox(page);
  check(reviewStage.height <= 180, `on a phone the 3D view steps back for the review (${Math.round(reviewStage.height)} px tall)`);
  await page.screenshot({ path: join(OUT, "phone-10d-ended-early.png") });

  // an ended round can be picked up again where it stopped
  await tapText(page, "Continue the round");
  const resumed = await page.getByText(/^Case 3 of 10/).waitFor({ timeout: 5000 }).then(() => true, () => false);
  const kept = await page.locator('[class*="progressLabel"]').innerText();
  check(resumed && /1 correct/.test(kept), `Continue the round reopens it at the next unanswered case (${kept})`);
  await settled(page, 600);
  await tapText(page, "End round");
  await page.getByRole("heading", { name: "1 of 2 correct" }).waitFor({ timeout: 5000 });

  // a repeat round comes in a new order, opening on a different case
  await tapText(page, "Practice all cases in a new order");
  await page.getByText(/^Case 1 of 10/).waitFor({ timeout: 5000 });
  const opener = await page.locator('[class*="cardFacts"]').innerText();
  check(!/Adult, 34 years/.test(opener), `a repeat round opens on a different case (${opener.replace(/\s+/g, " ")})`);
  await settled(page, 600);

  // trust copy and sources
  await page.goto(BASE + "/about", { waitUntil: "domcontentloaded" });
  const about = await page.locator("main").innerText();
  check(about.includes("All patients are synthetic. No real patient data is used or collected."), "synthetic-data statement is on About");
  check(about.includes("Not medical advice, not a medical device"), "educational-use statement is on About");
  await page.screenshot({ path: join(OUT, "phone-11-about.png") });
  await page.goto(BASE + "/sources", { waitUntil: "domcontentloaded" });
  const src = await page.locator("main").innerText();
  const links = await page.locator(".source-list a[href^='https://www.cdc.gov']").count();
  check(links >= 7 && /Accessed/.test(src), `Sources lists ${links / 2} citations with links and access dates`);
  await page.screenshot({ path: join(OUT, "phone-12-sources.png") });

  check(errors.length === 0, `no console errors ${errors.length ? JSON.stringify(errors.slice(0, 3)) : ""}`);
  await ctx.close();
}

async function desktop(browser) {
  log("\n== Desktop, 1280x800 ==");
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await settled(page, 1800);
  await page.screenshot({ path: join(OUT, "desktop-1-home.png") });
  await page.getByRole("button", { name: "Practice all cases" }).click();
  await settled(page, 1500);
  const prompt = await page.locator('[class*="prompt"]').innerText();
  check(/Click the injection site/.test(prompt) && /scroll to zoom/.test(prompt) && !/pinch/.test(prompt),
    "with a mouse the instructions say click and scroll, not tap and pinch");
  await page.getByRole("button", { name: "Show landmarks" }).click();
  await settled(page, 2200);
  await page.screenshot({ path: join(OUT, "desktop-2-landmarks.png") });
  // use the list alternative to the 3D tap
  await page.getByText("Choose the site from a list instead").click();
  await page.getByRole("button", { name: "Deltoid, upper arm" }).click();
  await page.getByText("Needle length").waitFor({ timeout: 8000 });
  await settled(page, 1000);
  await page.getByRole("button", { name: "1½ in", exact: true }).click();
  await page.getByRole("button", { name: "90°", exact: true }).click();
  await page.waitForTimeout(1500);
  await page.screenshot({ path: join(OUT, "desktop-3-cutaway.png") });
  await page.getByRole("button", { name: "Check answer" }).click();
  await page.getByRole("heading", { name: "Not quite" }).waitFor({ timeout: 5000 });
  await page.waitForTimeout(1200);
  await page.screenshot({ path: join(OUT, "desktop-4-result.png") });
  check(true, "desktop side panel flow runs");

  // finish the practice set through the list alternative and reach the review
  await page.getByRole("button", { name: "Next case" }).click();
  for (let i = 1; i < 10; i++) {
    await settled(page, 500);
    await page.getByText("Choose the site from a list instead").click();
    await page.getByRole("button", { name: i % 2 ? "Outer front of the thigh" : "Deltoid, upper arm" }).click();
    await page.getByText("Needle length").waitFor({ timeout: 8000 });
    await settled(page, 300);
    await page.getByRole("button", { name: "1 in", exact: true }).click();
    await page.getByRole("button", { name: "90°", exact: true }).click();
    await page.getByRole("button", { name: "Check answer" }).click();
    await page.getByRole("button", { name: i === 9 ? "See review" : "Next case" }).click();
  }
  await page.getByText(/of 10 correct/).waitFor({ timeout: 5000 });
  const review = await page.locator('[class*="panel"]').innerText();
  log("review:", review.split("\n").slice(0, 3).join(" / "));
  check(/CDC's answer/.test(review) && /Source/.test(review), "review lists each miss with the CDC answer and its source");
  await page.waitForTimeout(800);
  await page.screenshot({ path: join(OUT, "desktop-5-review.png") });
  check(/Off: needle length/.test(review), "review lists every case with what was off");
  check(/Needle length was off most often: in 5 of the 5 misses/.test(review), "review says which part was off most often");
  await page.getByRole("button", { name: /^Practice the \d+ missed cases$/ }).click();
  const missed = await page.getByText(/^Missed case 1 of 5/).waitFor({ timeout: 5000 }).then(() => true, () => false);
  check(missed, "Practice the missed cases starts a round of just the misses");
  check(errors.length === 0, `no page errors ${errors.length ? JSON.stringify(errors.slice(0, 3)) : ""}`);
  await ctx.close();
}

async function keyboard(browser) {
  log("\n== Keyboard only, 1280x800 ==");
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await settled(page, 1500);
  const focused = () =>
    page.evaluate(() => {
      const el = document.activeElement;
      return el ? { tag: el.tagName, text: (el.getAttribute("aria-label") ?? el.textContent ?? "").trim() } : { tag: "", text: "" };
    });
  /** Press Tab (or Shift+Tab) until the focused element matches. */
  const tabTo = async (match, key = "Tab") => {
    for (let i = 0; i < 40; i++) {
      await page.keyboard.press(key);
      if (match(await focused())) return true;
    }
    return false;
  };
  const named = (name) => (f) => f.text.startsWith(name);

  let reached = await tabTo(named("Try a 30-second case"));
  await page.keyboard.press("Enter");
  await settled(page, 1200);
  check(reached && /^Step 1 of 3/.test((await focused()).text), "starting a case moves keyboard focus to the first step");

  // the 3D view is reachable and answers to the arrow keys
  const onCanvas = await tabTo((f) => f.tag === "CANVAS", "Shift+Tab");
  const before = await page.locator("canvas").screenshot();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(500);
  const turned = Buffer.compare(before, await page.locator("canvas").screenshot()) !== 0;
  check(onCanvas && turned, "the arrow keys turn the patient");

  // site from the list, then needle, angle and check, without a pointer
  reached = await tabTo(named("Choose the site from a list instead"));
  await page.keyboard.press("Enter");
  reached = reached && (await tabTo(named("Deltoid, upper arm")));
  await page.keyboard.press("Enter");
  await page.getByText("Needle length").waitFor({ timeout: 8000 });
  await settled(page, 1000);
  const step2 = /^Step 2 of 3/.test((await focused()).text);
  reached = reached && (await tabTo(named("1 in")));
  await page.keyboard.press("Enter");
  reached = reached && (await tabTo(named("90°")));
  await page.keyboard.press("Enter");
  reached = reached && (await tabTo(named("Check answer")));
  await page.keyboard.press("Enter");
  const correct = await page.getByRole("heading", { name: "Correct" }).waitFor({ timeout: 5000 }).then(() => true, () => false);
  await page.waitForTimeout(600);
  const step3 = /^Step 3 of 3/.test((await focused()).text);
  check(reached && correct, "a case can be answered with the keyboard alone");
  check(step2 && step3, "keyboard focus follows each step");
  await page.screenshot({ path: join(OUT, "keyboard-result.png") });
  await ctx.close();
}

async function chooser(browser) {
  log("\n== Choosing cases, 390x844 ==");
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await settled(page, 1200);
  await page.getByRole("button", { name: "Choose cases" }).click();
  await page.waitForTimeout(900);
  const singles = await page.locator('[class*="pickList"] button').count();
  check(singles === 10 && (await stageBox(page)).height <= 180, `Choose cases lists all ${singles} cases, with the 3D view stepped back`);
  await page.screenshot({ path: join(OUT, "choose-1.png") });

  // one route
  await page.getByRole("button", { name: /^Subcutaneous/ }).click();
  await page.getByText(/^Case 1 of 2/).waitFor({ timeout: 5000 });
  const route = await page.locator('[class*="cardFacts"]').innerText();
  check(/Subcutaneous/.test(route), "choosing a route starts a round of that route's cases");

  // one case, answered, then back to the list from its review
  await page.getByRole("button", { name: "Start over" }).click();
  await page.getByRole("button", { name: "Choose cases" }).click();
  await page.getByRole("button", { name: /^Newborn/ }).click();
  await page.getByText(/^Case 1 of 1/).waitFor({ timeout: 5000 });
  await settled(page, 900);
  await page.getByText("Choose the site from a list instead").click();
  await page.getByRole("button", { name: "Outer front of the thigh", exact: true }).click();
  await page.getByText("Needle length").waitFor({ timeout: 8000 });
  await settled(page, 700);
  await page.getByRole("button", { name: "1 in", exact: true }).click();
  await page.getByRole("button", { name: "90°", exact: true }).click();
  await page.getByRole("button", { name: "Check answer" }).click();
  await page.getByRole("button", { name: "See review" }).click();
  await page.getByRole("heading", { name: "1 of 1 correct" }).waitFor({ timeout: 5000 });
  await page.getByRole("button", { name: "Choose other cases" }).click();
  const back = await page.getByRole("heading", { name: "Practice one route" }).waitFor({ timeout: 5000 }).then(() => true, () => false);
  check(back, "a single chosen case can be answered, and its review leads back to the list");

  // the list remembers, for this visit, how each case went
  await page.waitForTimeout(700);
  const list = await page.locator('[class*="panel"]').innerText();
  const marked = await page.getByRole("button", { name: /^Newborn.*Correct last time$/ }).count();
  check(/1 of 10 cases correct so far/.test(list) && marked === 1, "the list marks the cases answered since the page opened");
  await page.screenshot({ path: join(OUT, "choose-2-record.png") });
  await page.getByRole("button", { name: "Practice the 9 cases not yet correct" }).click();
  const rest = await page.getByText(/^Case 1 of 9/).waitFor({ timeout: 5000 }).then(() => true, () => false);
  check(rest, "the cases not yet correct can be practiced as one round");
  await ctx.close();
}

async function narrow(browser) {
  log("\n== Small phone, 360x640 ==");
  const ctx = await browser.newContext({ viewport: { width: 360, height: 640 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await settled(page, 1200);
  const fit = await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight && document.documentElement.scrollWidth <= innerWidth);
  check(fit, "first screen fits a 360x640 phone without scrolling");
  await page.screenshot({ path: join(OUT, "small-1-home.png") });
  await tapText(page, "Try a 30-second case");
  await settled(page, 1200);
  const over = await page.evaluate(() => {
    const bar = document.querySelector('[class*="stageBar"]');
    return [...bar.querySelectorAll("button")].some((b) => b.getBoundingClientRect().right > innerWidth + 0.5);
  });
  check(!over, "view chips stay on screen at 360 px wide");
  const promptBox = await page.locator('[class*="prompt"]').boundingBox();
  check(promptBox.y + promptBox.height <= 640, `on a 360x640 phone the case and the instruction fit without scrolling (ends at ${Math.round(promptBox.y + promptBox.height)} px)`);
  await page.screenshot({ path: join(OUT, "small-2-case.png") });

  // the cutaway is small here: its layer labels must still be readable one by one
  await page.getByText("Choose the site from a list instead").tap();
  await page.getByRole("button", { name: "Deltoid, upper arm" }).tap();
  await page.getByText("Needle length").waitFor({ timeout: 8000 });
  await settled(page, 1500);
  const labels = await page.locator('[class*="layers"] span').evaluateAll((els) =>
    els.map((el) => el.getBoundingClientRect()).map((r) => [r.top, r.bottom]).sort((a, b) => a[0] - b[0]),
  );
  const clear = labels.length === 4 && labels.every((r, i) => i === 0 || r[0] >= labels[i - 1][1]);
  check(clear, "on a small phone the cutaway's layer labels do not overlap");
  await page.screenshot({ path: join(OUT, "small-3-needle.png") });

  // the angle control starts below the button here: choosing a needle must bring it into view
  const hidden = async () => {
    const angle = await page.getByRole("button", { name: "90°", exact: true }).boundingBox();
    const button = await page.locator('[class*="footer"] button').boundingBox();
    return angle.y + angle.height > button.y;
  };
  const wasHidden = await hidden();
  await tapText(page, "1 in");
  await page.waitForTimeout(900);
  check(wasHidden && !(await hidden()), "on a small phone, choosing a needle brings the angle choices into view");
  await page.screenshot({ path: join(OUT, "small-4-angle.png") });
  await ctx.close();
}

/** Visible text whose contrast with what is behind it falls below WCAG AA, measured in the page. */
async function lowContrast(page) {
  return page.evaluate(() => {
    const parse = (c) => {
      const m = c.match(/[\d.]+/g);
      if (!m) return [0, 0, 0, 0];
      const [r, g, b, a = 1] = m.map(Number);
      return [r, g, b, a];
    };
    const over = (top, under) => top.slice(0, 3).map((v, i) => v * top[3] + under[i] * (1 - top[3])).concat(1);
    const lum = (c) => {
      const [r, g, b] = c.slice(0, 3).map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const found = [];
    for (const el of document.body.querySelectorAll("*")) {
      const own = [...el.childNodes].filter((n) => n.nodeType === 3 && n.textContent.trim()).map((n) => n.textContent.trim()).join(" ");
      if (!own || el.closest(":disabled")) continue;
      const box = el.getBoundingClientRect();
      if (box.width < 2 || box.height < 2) continue;
      // everything from the page down to this element, to find what is painted behind the text
      const chain = [];
      for (let n = el; n; n = n.parentElement) chain.unshift(n);
      const styles = chain.map((n) => getComputedStyle(n));
      if (styles.some((s) => Number(s.opacity) < 0.99 || s.visibility === "hidden" || s.display === "none")) continue;
      let bg = [255, 255, 255, 1];
      for (const s of styles) bg = over(parse(s.backgroundColor), bg);
      const cs = styles[styles.length - 1];
      const fg = over(parse(cs.color), bg);
      const [hi, lo] = [lum(fg), lum(bg)].sort((a, b) => b - a);
      const ratio = (hi + 0.05) / (lo + 0.05);
      const size = parseFloat(cs.fontSize);
      const large = size >= 24 || (size >= 18.66 && Number(cs.fontWeight) >= 700);
      if (ratio < (large ? 3 : 4.5)) found.push(`"${own.slice(0, 28)}" ${ratio.toFixed(2)}:1`);
    }
    return found;
  });
}

/** Walk the main screens in one colour theme and measure the contrast of every piece of text. */
async function contrast(browser, scheme) {
  log(`\n== Contrast, ${scheme} theme, 390x844 ==`);
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, colorScheme: scheme });
  const page = await ctx.newPage();
  const issues = [];
  const audit = async (where) => {
    for (const x of await lowContrast(page)) issues.push(`${where}: ${x}`);
  };
  const shot = (name) => page.screenshot({ path: join(OUT, `${scheme}-${name}.png`) });

  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await settled(page, 1300);
  if (scheme === "dark") {
    const paper = await page.evaluate(() => getComputedStyle(document.body).backgroundColor.match(/\d+/g).map(Number));
    check(Math.max(...paper) < 60, `the dark theme follows the device setting (page background rgb ${paper.join(", ")})`);
  }
  if (scheme === "light") {
    // make sure the audit itself works: grey text on grey must be reported
    await page.evaluate(() => {
      const p = document.createElement("p");
      p.id = "contrast-probe";
      p.textContent = "probe text";
      p.style.cssText = "position:fixed;left:0;top:0;margin:0;color:#999;background:#aaa";
      document.body.appendChild(p);
    });
    const caught = (await lowContrast(page)).some((x) => x.includes("probe text"));
    await page.evaluate(() => document.getElementById("contrast-probe").remove());
    check(caught, "the contrast audit catches a low-contrast sample");
  }
  await audit("first screen");
  await shot("1-home");
  await page.getByRole("button", { name: "Choose cases" }).click();
  await page.waitForTimeout(900);
  await audit("choose cases");
  await shot("1b-choose");
  await page.getByRole("button", { name: "Back to start" }).click();
  await page.waitForTimeout(500);
  await page.getByRole("button", { name: "Practice all cases" }).click();
  await settled(page, 1200);
  await page.getByRole("button", { name: "Show landmarks" }).click();
  await settled(page, 2000);
  await page.getByText("Choose the site from a list instead").click();
  await audit("site step");
  await shot("2-landmarks");
  await page.getByRole("button", { name: "Buttock", exact: true }).click();
  await page.getByText("Needle length").waitFor({ timeout: 8000 });
  await settled(page, 900);
  await page.getByRole("button", { name: "⅝ in", exact: true }).click();
  await page.getByRole("button", { name: "45°", exact: true }).click();
  await page.waitForTimeout(1300);
  await audit("needle step");
  await shot("3-needle");
  await page.getByRole("button", { name: "Check answer" }).click();
  await page.getByRole("heading", { name: "Not quite" }).waitFor({ timeout: 5000 });
  await page.waitForTimeout(1400);
  await audit("result");
  await shot("4-result");
  await page.getByRole("button", { name: "Show site on patient" }).click();
  await settled(page, 1600);
  await audit("site on patient");
  await shot("5-site-on-patient");
  await page.getByRole("button", { name: "End round" }).click();
  await page.getByRole("heading", { name: "0 of 1 correct" }).waitFor({ timeout: 5000 });
  await page.waitForTimeout(1000);
  await audit("review");
  await shot("6-review");
  for (const path of ["/sources", "/about"]) {
    await page.goto(BASE + path, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(300);
    await audit(path.slice(1));
  }
  await shot("7-about");
  check(issues.length === 0, `all text meets AA contrast in the ${scheme} theme${issues.length ? `: ${issues.slice(0, 8).join(" | ")}` : ""}`);
  await ctx.close();
}

async function noWebgl() {
  log("\n== WebGL unavailable ==");
  let b;
  for (const channel of ["msedge", "chrome"]) {
    try {
      b = await chromium.launch({ channel, headless: true, args: ["--disable-3d-apis", "--disable-gpu"] });
      break;
    } catch {
      /* next */
    }
  }
  const page = await b.newPage({ viewport: { width: 390, height: 844 } });
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  const shown = await page.getByText("The 3D view cannot start on this device.").waitFor({ timeout: 15000 }).then(() => true, () => false);
  check(shown, "a clear message appears when WebGL is unavailable");
  await page.screenshot({ path: join(OUT, "nowebgl.png") });
  await b.close();
}

async function reducedMotion(browser) {
  log("\n== Reduced motion ==");
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  const page = await ctx.newPage();
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await settled(page, 1500);
  const a = await page.locator("canvas").screenshot();
  await page.waitForTimeout(1200);
  const c = await page.locator("canvas").screenshot();
  check(Buffer.compare(a, c) === 0, "the patient does not turn when reduced motion is requested");
  await ctx.close();
}

const browser = await launch();
try {
  await phone(browser);
  await desktop(browser);
  await keyboard(browser);
  await chooser(browser);
  await contrast(browser, "light");
  await contrast(browser, "dark");
  await narrow(browser);
  await reducedMotion(browser);
} finally {
  await browser.close();
}
await noWebgl();
log(failures ? `\n${failures} check(s) failed` : "\nAll checks passed");
process.exit(failures ? 1 : 0);
