"use client";

import { useEffect, useState } from "react";
import { Check, Download } from "lucide-react";
import { Button } from "@/components/ui";

/** Chrome, Edge and Samsung Internet offer installing through this event; Safari and Firefox do not. */
interface InstallEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}
declare global {
  interface Window {
    __prismInstall?: InstallEvent;
  }
}
const READY = "prismgeo:install";

/** Runs before the page's own code: the browser may offer installing before that has loaded. */
const KEEP_OFFER = `addEventListener("beforeinstallprompt",function(e){e.preventDefault();window.__prismInstall=e;dispatchEvent(new Event("${READY}"))})`;

/** Part of every page's head: what makes PrismGEO installable. */
export function AppHead() {
  return (
    <>
      {/* The browser asks for this file without the sign-in unless told otherwise; behind a team login it would get none */}
      <link rel="manifest" href="/manifest.webmanifest" crossOrigin="use-credentials" />
      {/* On an iPhone's home screen: a window of its own, and the name under the icon */}
      <meta name="mobile-web-app-capable" content="yes" />
      <meta name="apple-mobile-web-app-capable" content="yes" />
      <meta name="apple-mobile-web-app-title" content="PrismGEO" />
      <script dangerouslySetInnerHTML={{ __html: KEEP_OFFER }} />
    </>
  );
}

/** Starts the small helper that shows a page of our own without a connection (public/sw.js). */
export function AppStart() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js").catch(() => {}); // PrismGEO works without it
  }, []);
  return null;
}

type Device = "ios" | "android" | "mac-safari" | "firefox" | "computer";

function thisDevice(): Device {
  const ua = navigator.userAgent;
  // An iPad presents itself as a Mac, but has a touch screen
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return "ios";
  if (/Android/.test(ua)) return "android";
  if (/Firefox/.test(ua)) return "firefox";
  if (/Macintosh/.test(ua) && /Safari/.test(ua) && !/Chrome|Chromium|Edg/.test(ua)) return "mac-safari";
  return "computer";
}

const STEPS: Record<Device, string[]> = {
  ios: ["Tap the Share button (a square with an arrow up). In some versions it is behind the ··· button.", "Choose Add to Home Screen. Scroll down if you don't see it.", "Tap Add. PrismGEO is now on your home screen."],
  android: ["Open the browser's menu (⋮).", "Choose Install app or Add to Home screen.", "Confirm. PrismGEO is now among your apps."],
  "mac-safari": ["In the menu bar choose File, then Add to Dock.", "Choose Add."],
  firefox: ["Firefox on a computer may not offer installing. Open this page in Chrome, Edge or Safari."],
  computer: ["Choose the install icon in the address bar, or Install in the browser's menu."],
};

/** Installing PrismGEO on the device in hand: one button where the browser allows it, otherwise the steps. */
export function InstallHere() {
  const [device, setDevice] = useState<Device | null>(null);
  const [offer, setOffer] = useState<InstallEvent | null>(null);
  const [installed, setInstalled] = useState(false);

  useEffect(() => {
    setDevice(thisDevice());
    setInstalled(matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true);
    const ready = () => setOffer(window.__prismInstall ?? null);
    const done = () => {
      window.__prismInstall = undefined;
      setOffer(null);
      setInstalled(true);
    };
    ready();
    window.addEventListener(READY, ready);
    window.addEventListener("appinstalled", done);
    return () => {
      window.removeEventListener(READY, ready);
      window.removeEventListener("appinstalled", done);
    };
  }, []);

  const install = async () => {
    if (!offer) return;
    await offer.prompt();
    await offer.userChoice;
    // The browser accepts one answer per offer; it makes a new offer when there may be another
    window.__prismInstall = undefined;
    setOffer(null);
  };

  return (
    <div aria-live="polite">
      {installed ? (
        <p className="flex items-center gap-2 text-sm text-zinc-700">
          <Check className="h-4 w-4 shrink-0 text-emerald-700" aria-hidden /> PrismGEO is installed on this device.
        </p>
      ) : offer ? (
        <Button variant="primary" onClick={install}>
          <Download className="h-4 w-4" aria-hidden /> Install PrismGEO
        </Button>
      ) : device ? (
        <ol className="list-decimal space-y-1.5 pl-5 text-sm leading-relaxed text-zinc-700">
          {STEPS[device].map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ol>
      ) : (
        <div className="skeleton h-11 w-44" />
      )}
    </div>
  );
}
