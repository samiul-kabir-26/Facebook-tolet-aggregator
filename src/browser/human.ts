import type { Page } from 'playwright';

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function randInt(min: number, max: number): number {
  return Math.floor(min + Math.random() * (max - min + 1));
}

export async function randomDelay([min, max]: readonly [number, number]): Promise<void> {
  await sleep(randInt(min, max));
}

/** Scrolls a random 60–90% of the viewport in small wheel steps. */
export async function humanScroll(page: Page): Promise<void> {
  const vp = page.viewportSize() ?? { width: 1366, height: 900 };
  const total = vp.height * (0.6 + Math.random() * 0.3);
  const steps = randInt(4, 7);
  await page.mouse.move(randInt(vp.width * 0.3, vp.width * 0.6), randInt(vp.height * 0.3, vp.height * 0.7));
  for (let i = 0; i < steps; i++) {
    await page.mouse.wheel(0, total / steps + randInt(-15, 15));
    await sleep(randInt(60, 220));
  }
}

/** Occasionally moves the mouse to a random spot. */
export async function jitterMouse(page: Page): Promise<void> {
  if (Math.random() > 0.35) return;
  const vp = page.viewportSize() ?? { width: 1366, height: 900 };
  await page.mouse.move(randInt(100, vp.width - 100), randInt(100, vp.height - 100), { steps: randInt(5, 15) });
}

/** Types like a person (used only for the optional credential autofill). */
export async function humanType(page: Page, selector: string, text: string): Promise<void> {
  const loc = page.locator(selector).first();
  await loc.click();
  await sleep(randInt(200, 500));
  await loc.pressSequentially(text, { delay: randInt(60, 140) });
}
