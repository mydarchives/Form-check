// Form Check Pro: the paywall in the iPhone app.
//
// The first analysis is free; after that the app shows the paywall (yearly or monthly,
// with the free trial set up in App Store Connect). Purchases go through Apple, with
// RevenueCat checking receipts and keeping track of who has Pro.
//
// Nothing here runs on the website, or in the app until RC_IOS_KEY is filled in:
// without the key everything stays free.

import { isNativeApp } from "./native.js";

// RevenueCat → Project → API keys → the public iOS key (starts with "appl_").
// It's meant to be public, so it is fine in this file.
export const RC_IOS_KEY = "";
const ENTITLEMENT = "pro"; // RevenueCat entitlement id
const FREE_KEY = "fc-free-used";
const PRIVACY_URL = "https://mydarchives.github.io/Form-check/privacy.html";
const TERMS_URL = "https://www.apple.com/legal/internet-services/itunes/dev/stdeula/";

const P = () => globalThis.Capacitor?.Plugins?.Purchases;
export const paywallOn = () => isNativeApp() && !!RC_IOS_KEY && !!P();
const hasPro = (ci) => !!ci?.entitlements?.active?.[ENTITLEMENT];

let ready = null, pro = false;
export function initPurchases() {
  if (!paywallOn()) return Promise.resolve();
  ready ??= (async () => {
    await P().configure({ apiKey: RC_IOS_KEY });
    P().addCustomerInfoUpdateListener((ci) => { pro = hasPro(ci); });
    const { customerInfo } = await P().getCustomerInfo();
    pro = hasPro(customerInfo);
  })().catch((e) => { console.warn("purchases:", e); ready = null; });
  return ready;
}

const freeUsed = () => { try { return localStorage.getItem(FREE_KEY) === "1"; } catch { return false; } };
export function markFreeUsed() { if (paywallOn()) try { localStorage.setItem(FREE_KEY, "1"); } catch {} }

// Can this analysis start? Shows the paywall when the free one is used up.
export async function canAnalyze() {
  if (!paywallOn()) return true;
  await initPurchases();
  if (pro || !freeUsed()) return true;
  return showPaywall();
}

const UNIT = { DAY: "day", WEEK: "week", MONTH: "month", YEAR: "year" };
function trialText(intro) {
  if (!intro || intro.price > 0) return null;
  const n = intro.periodNumberOfUnits, u = UNIT[intro.periodUnit] || "day";
  return u === "week" ? `${n * 7}-day` : `${n}-${u}`; // "7-day", "1-month"
}
const isCancel = (e) => e?.code === "1" || e?.code === 1 || e?.data?.userCancelled || /cancel/i.test(e?.message || "");
const el = (tag, cls, text) => { const x = document.createElement(tag); if (cls) x.className = cls; if (text != null) x.textContent = text; return x; };

// Resolves true once the user has Pro, false if they close it.
export function showPaywall() {
  return new Promise((resolve) => {
    const wrap = el("div", "paywall");
    const box = el("div", "pw-box");
    wrap.appendChild(box);
    const close = el("button", "pw-close", "×");
    close.setAttribute("aria-label", "Close");
    box.append(close, el("div", "pw-icon", "🏋️"), el("h2", null, "Form Check Pro"),
      el("p", "pw-sub", "You've used your free analysis. Keep checking every set:"));
    const ul = el("ul", "pw-list");
    for (const t of ["Unlimited form checks for every lift", "Rep-by-rep scores and how-to-fix drills",
      "Shareable videos with your stats", "Progress tracking across sessions", "Videos never leave your phone"]) ul.appendChild(el("li", null, t));
    box.appendChild(ul);
    const plans = el("div", "pw-plans");
    const status = el("p", "pw-status", "Loading prices…");
    const buy = el("button", "pw-buy", "Continue"); buy.disabled = true;
    const fine = el("p", "pw-fine");
    const links = el("p", "pw-links");
    const restore = el("button", "ghost pw-restore", "Restore purchases");
    links.innerHTML = `<a href="${TERMS_URL}" target="_blank" rel="noopener">Terms of Use</a> · <a href="${PRIVACY_URL}" target="_blank" rel="noopener">Privacy Policy</a>`;
    box.append(plans, status, buy, fine, restore, links);
    document.body.appendChild(wrap);
    document.body.classList.add("pw-open");

    let chosen = null, trials = {};
    const done = (ok) => { wrap.remove(); document.body.classList.remove("pw-open"); resolve(ok); };
    close.addEventListener("click", () => done(false));

    const busy = (on, text) => { buy.disabled = on || !chosen; restore.disabled = on; if (text != null) status.textContent = text; };
    const describe = () => {
      if (!chosen) return;
      const pr = chosen.product, per = chosen.packageType === "ANNUAL" ? "year" : "month";
      const trial = trials[pr.identifier];
      buy.textContent = trial ? `Start ${trial} free trial` : "Subscribe";
      fine.textContent = (trial ? `Free for the ${trial} trial, then ${pr.priceString}/${per}. ` : `${pr.priceString}/${per}. `) +
        "Renews automatically unless cancelled at least 24 hours before the end of the period. " +
        "Payment is charged to your Apple ID. Cancel anytime in Settings → your name → Subscriptions.";
      plans.querySelectorAll(".pw-plan").forEach((b) => b.classList.toggle("on", b.dataset.id === chosen.identifier));
    };

    (async () => {
      try {
        await initPurchases();
        const { current } = await P().getOfferings();
        const pkgs = [current?.annual, current?.monthly].filter(Boolean);
        if (!pkgs.length) throw new Error("no packages");
        const ids = pkgs.map((p) => p.product.identifier);
        let elig = {};
        try { elig = await P().checkTrialOrIntroductoryPriceEligibility({ productIdentifiers: ids }); } catch {}
        for (const p of pkgs) {
          const t = trialText(p.product.introPrice);
          if (t && elig[p.product.identifier]?.status !== 1) trials[p.product.identifier] = t; // 1 = trial already used
        }
        const monthly = current.monthly?.product.price;
        for (const p of pkgs) {
          const yearly = p.packageType === "ANNUAL";
          const b = el("button", "pw-plan"); b.dataset.id = p.identifier;
          const save = yearly && monthly ? Math.round((1 - p.product.price / (monthly * 12)) * 100) : 0;
          b.innerHTML = `<span class="pw-name">${yearly ? "Yearly" : "Monthly"}${save > 0 ? ` <em>Save ${save}%</em>` : ""}</span>` +
            `<span class="pw-price">${p.product.priceString}/${yearly ? "year" : "month"}</span>` +
            `<span class="pw-note">${[trials[p.product.identifier] && `${trials[p.product.identifier]} free trial`,
              yearly && p.product.pricePerMonthString && `just ${p.product.pricePerMonthString}/month`].filter(Boolean).join(" · ")}</span>`;
          b.addEventListener("click", () => { chosen = p; describe(); });
          plans.appendChild(b);
        }
        chosen = pkgs[0];
        describe();
        busy(false, "");
      } catch (e) {
        console.warn("offerings:", e);
        status.textContent = "Couldn't load prices. Check your internet connection and try again.";
      }
    })();

    buy.addEventListener("click", async () => {
      if (!chosen) return;
      busy(true, "");
      try {
        const { customerInfo } = await P().purchasePackage({ aPackage: chosen });
        pro = hasPro(customerInfo);
        if (pro) return done(true);
        busy(false, "The purchase didn't go through. Please try again.");
      } catch (e) {
        busy(false, isCancel(e) ? "" : `Purchase failed: ${e?.message || e}`);
      }
    });

    restore.addEventListener("click", async () => {
      busy(true, "Restoring…");
      try {
        const { customerInfo } = await P().restorePurchases();
        pro = hasPro(customerInfo);
        if (pro) return done(true);
        busy(false, "No active subscription found for this Apple ID.");
      } catch (e) {
        busy(false, `Restore failed: ${e?.message || e}`);
      }
    });
  });
}
