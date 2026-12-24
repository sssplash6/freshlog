"use client";

import { useEffect, useRef, useState } from "react";

import { starAt } from "@/lib/recap";
import styles from "./recap.module.css";

/** Four hours of the same day. `dark` is the ink that reads on it. */
const SKIES = [
  { name: "Morning", top: "#ffd08a", low: "#fff0d2", ink: "#1b1a2b", sun: "#f18d05" },
  { name: "Sunset", top: "#5b2a57", low: "#a8482f", ink: "#ffffff", sun: "#ffb648" },
  { name: "Dusk", top: "#1d2b55", low: "#6b3a62", ink: "#ffffff", sun: "#ffd9a0" },
  { name: "Night", top: "#0a1a33", low: "#124b84", ink: "#ffffff", sun: "#f4f1e6" },
] as const;

export type ShareFacts = {
  title: string;
  hours: string;
  hoursLabel: string;
  facts: string[];
  type: string;
  days: string[];
};

const W = 1080;
const H = 1920;

/** Largest size at which `text` fits, so a long name shrinks instead of running off. */
function fit(ctx: CanvasRenderingContext2D, text: string, font: string, size: number, width: number) {
  let s = size;
  do ctx.font = `700 ${s}px ${font}`;
  while (ctx.measureText(text).width > width && (s -= 4) > 24);
}

function draw(canvas: HTMLCanvasElement, sky: (typeof SKIES)[number], f: ShareFacts, display: string, body: string) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const wash = ctx.createLinearGradient(0, 0, 0, H);
  wash.addColorStop(0, sky.top);
  wash.addColorStop(1, sky.low);
  ctx.fillStyle = wash;
  ctx.fillRect(0, 0, W, H);

  ctx.fillStyle = sky.ink;
  for (const day of f.days) {
    const s = starAt(day);
    ctx.globalAlpha = 0.55 + s.r * 0.3;
    ctx.beginPath();
    ctx.arc(s.x * W, 130 + s.y * 720, 3 + s.r * 4, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  // Over the stars, so none of them shines through it.
  ctx.fillStyle = sky.sun;
  ctx.beginPath();
  ctx.arc(W - 190, 330, 120, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = sky.ink;

  const x = 88;
  const wide = W - x * 2;
  ctx.textBaseline = "alphabetic";
  fit(ctx, f.title, display, 52, wide);
  ctx.fillText(f.title, x, 1010);
  fit(ctx, f.hours, display, 260, wide);
  ctx.fillText(f.hours, x, 1270);
  ctx.font = `500 46px ${body}`;
  ctx.fillText(f.hoursLabel, x, 1345);
  f.facts.forEach((fact, i) => ctx.fillText(fact, x, 1445 + i * 66));
  fit(ctx, f.type, display, 68, wide);
  ctx.fillText(f.type, x, 1705);
  ctx.font = `600 38px ${body}`;
  ctx.globalAlpha = 0.85;
  ctx.fillText("freshlog", x, 1812);
  ctx.globalAlpha = 1;
}

/**
 * The picture to keep. Drawn on a canvas, so what is on screen IS the file.
 * It carries the reader's own first name and figures, and never anybody
 * else's name: it leaves the school the moment it is posted.
 */
export function RecapShare({ facts }: { facts: ShareFacts }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [sky, setSky] = useState(3);
  const [error, setError] = useState(false);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    let live = true;
    const css = getComputedStyle(canvas);
    const display = `${css.getPropertyValue("--font-recap")}, sans-serif`;
    const paint = () => live && draw(canvas, SKIES[sky], facts, display, css.fontFamily);
    paint();
    // Again once the face is in: a canvas does not repaint itself as text does.
    document.fonts.load(`700 52px ${display}`, facts.title).then(paint, () => {});
    return () => {
      live = false;
    };
  }, [sky, facts]);

  const save = async () => {
    setError(false);
    const blob = await new Promise<Blob | null>((done) => (ref.current ? ref.current.toBlob(done, "image/png") : done(null)));
    if (!blob) return setError(true);
    const file = new File([blob], "my-2026-on-freshlog.png", { type: "image/png" });
    // A phone's own sheet, which offers Instagram, Telegram and Photos. A
    // computer has nothing better than the file itself.
    if (matchMedia("(pointer: coarse)").matches && navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file] });
      } catch (e) {
        if (!(e instanceof DOMException && e.name === "AbortError")) setError(true);
      }
      return;
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = file.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  return (
    <div className={styles.share}>
      <canvas
        ref={ref}
        width={W}
        height={H}
        role="img"
        aria-label={[facts.title, `${facts.hours} ${facts.hoursLabel}`, ...facts.facts, facts.type].join(". ")}
        className={styles.picture}
      />
      <fieldset className={styles.skies}>
        <legend className="sr-only">Sky</legend>
        {SKIES.map((s, i) => (
          <label key={s.name} title={s.name} className={styles.swatch}>
            <input type="radio" name="sky" checked={i === sky} onChange={() => setSky(i)} className="sr-only" />
            <span style={{ background: `linear-gradient(${s.top}, ${s.low})` }} />
            <span className="sr-only">{s.name}</span>
          </label>
        ))}
      </fieldset>
      <button type="button" onClick={save} className={styles.action}>
        Save the picture
      </button>
      {error && <p role="alert">That didn&apos;t work. Take a screenshot instead.</p>}
    </div>
  );
}
