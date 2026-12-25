"use client";

import { useEffect, useRef, useState } from "react";

import { GLYPHS, LOGO, LOGO_BOX, ringScale, SHIELD, SHIELD_BOX } from "@/components/recap/recap-art";
import styles from "./recap.module.css";

/** The academy's colours, four ways round. Every ink clears 4.5:1 on its field. */
const LOOKS = [
  { name: "Blue", field: "#124b84", rings: ["#0a2342", "#f18d06", "#ffd873"], glyph: "#0a2342", ink: "#ffffff" },
  { name: "Orange", field: "#f18d06", rings: ["#ffd873", "#124b84", "#ffffff"], glyph: "#124b84", ink: "#0a2342" },
  { name: "Sky", field: "#a9d3ff", rings: ["#ffffff", "#124b84", "#f18d06"], glyph: "#0a2342", ink: "#0a2342" },
  { name: "Night", field: "#0a2342", rings: ["#124b84", "#a9d3ff", "#ffffff"], glyph: "#124b84", ink: "#ffffff" },
] as const;

export type ShareFacts = {
  title: string;
  hours: string;
  hoursLabel: string;
  facts: string[];
  type: string;
};

const W = 1080;
const H = 1920;

/** Writes `text` at the largest size up to `size` that fits, and returns that size. */
function write(ctx: CanvasRenderingContext2D, text: string, font: string, size: number, x: number, y: number, width: number) {
  let s = size;
  do ctx.font = `400 ${s}px ${font}`;
  while (ctx.measureText(text).width > width && (s -= 4) > 24);
  ctx.fillText(text, x, y);
  return s;
}

function draw(canvas: HTMLCanvasElement, look: (typeof LOOKS)[number], f: ShareFacts, display: string, body: string) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = look.field;
  ctx.fillRect(0, 0, W, H);

  // The crest: rings running off three edges, cut level above the words.
  const shield = new Path2D(SHIELD);
  const size = 3.3;
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, W, 960);
  ctx.clip();
  for (let n = 11; n >= 0; n--) {
    const k = size * ringScale(n);
    ctx.setTransform(k, 0, 0, k, W / 2 - SHIELD_BOX.cx * k, 480 - SHIELD_BOX.cy * k);
    ctx.fillStyle = look.rings[(11 - n) % 3];
    ctx.fill(shield);
  }
  ctx.setTransform(3.6, 0, 0, 3.6, W / 2 - 180, 480 - 185);
  ctx.strokeStyle = look.glyph;
  ctx.lineWidth = 9;
  ctx.lineJoin = ctx.lineCap = "round";
  ctx.stroke(new Path2D(GLYPHS[f.type]));
  ctx.restore();

  const x = 80;
  const wide = W - x * 2;
  ctx.fillStyle = look.ink;
  write(ctx, f.type.toUpperCase(), display, 150, x, 1150, wide);
  ctx.font = `600 44px ${body}`;
  ctx.fillText(f.title, x, 1225);
  const big = write(ctx, f.hours, display, 380, x, 1640, 560);
  const beside = x + ctx.measureText(f.hours).width + 48;
  const lines = [f.hoursLabel, ...f.facts];
  ctx.font = `600 44px ${body}`;
  lines.forEach((line, i) => ctx.fillText(line, beside, 1640 - big * 0.86 + 44 + i * 68, W - x - beside));

  const k = 110 / LOGO_BOX.h;
  ctx.setTransform(k, 0, 0, k, x, 1735);
  for (const d of LOGO) ctx.fill(new Path2D(d));
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.textAlign = "right";
  ctx.fillText("freshlog", W - x, 1806);
  ctx.textAlign = "left";
}

/**
 * The picture to keep. Drawn on a canvas, so what is on screen IS the file.
 * It carries the reader's own first name and figures, and never anybody
 * else's name: it leaves the school the moment it is posted.
 */
export function RecapShare({ facts }: { facts: ShareFacts }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [look, setLook] = useState(0);
  const [error, setError] = useState(false);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    let live = true;
    const css = getComputedStyle(canvas);
    const display = `"Anton", "Oswald", ${css.getPropertyValue("--font-recap")}, sans-serif`;
    const paint = () => live && draw(canvas, LOOKS[look], facts, display, css.fontFamily);
    paint();
    // Again once the face is in: a canvas does not repaint itself as text does.
    document.fonts.load(`400 52px ${display}`, facts.type + facts.hours).then(paint, () => {});
    return () => {
      live = false;
    };
  }, [look, facts]);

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
        aria-label={[facts.title, facts.type, `${facts.hours} ${facts.hoursLabel}`, ...facts.facts].join(". ")}
        className={styles.picture}
      />
      <fieldset className={styles.looks}>
        <legend className="sr-only">Colour</legend>
        {LOOKS.map((l, i) => (
          <label key={l.name} title={l.name} className={styles.swatch}>
            <input type="radio" name="look" checked={i === look} onChange={() => setLook(i)} className="sr-only" />
            <span style={{ background: `linear-gradient(135deg, ${l.field} 50%, ${l.rings[1]} 50%)` }} />
            <span className="sr-only">{l.name}</span>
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
