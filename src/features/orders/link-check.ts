/**
 * Buyer link check (kept in step with the storefront's src/lib/checkout/link-check.ts). Only fields the product sets to the
 * "URL Link" input type are links. A link must be a real web address; https:// is added when the customer leaves it out.
 */
export const isLinkField = (field: { type?: string }) => field.type === "url";

export type LinkCheck = { ok: true; value: string } | { ok: false; message: string };

const INVALID = "Enter a valid link, e.g. https://www.tiktok.com/@username/video/123…";

export function checkLink(raw: string): LinkCheck {
  const text = raw.trim();
  if (!text || /\s/.test(text)) return { ok: false, message: INVALID };
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return { ok: false, message: INVALID };
  }
  const host = url.hostname;
  if ((url.protocol !== "https:" && url.protocol !== "http:") || !host.includes(".") || host.endsWith(".")) {
    return { ok: false, message: INVALID };
  }
  return { ok: true, value: url.href };
}
