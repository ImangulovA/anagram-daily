// ---------------------------------------------------------------------------
// Share a result text. PLATFORM code, game-agnostic; copied byte-identically
// into every game repo (app/src/lib/platform/share.js).
//
// Rule (2026-12-04, after "the Share button does nothing" reports):
//   * Phones/tablets: the native share sheet (navigator.share).
//   * Desktop: copy to the clipboard. Desktop Chrome/Edge also expose
//     navigator.share, but on Windows/macOS it opens the OS share panel
//     instead of copying, which players read as "the button is broken".
//   * Share sheet failed (not cancelled) -> fall back to copying.
//   * Every copy route failed (in-app browsers of Telegram/VK/Instagram can
//     block both) -> 'failed'; the page then shows the text to copy by hand.
//
// Returns 'shared' | 'cancelled' | 'copied' | 'failed'.
// Call it straight from the click handler (no await before it), so the
// browser still sees the user gesture.
// ---------------------------------------------------------------------------

export function isMobileDevice() {
  const uad = navigator.userAgentData;
  if (uad && typeof uad.mobile === 'boolean' && uad.mobile) return true;
  const ua = navigator.userAgent || '';
  if (/Android|iPhone|iPad|iPod|Mobile|Silk|Kindle|Opera Mini/i.test(ua)) return true;
  // iPadOS 13+ reports itself as a Mac.
  return /Macintosh/.test(ua) && navigator.maxTouchPoints > 1;
}

export async function shareResult(text) {
  if (navigator.share && isMobileDevice()) {
    try {
      await navigator.share({ text });
      return 'shared';
    } catch (e) {
      // The player closed the share sheet on purpose: do nothing.
      if (e && e.name === 'AbortError') return 'cancelled';
      // Any other failure (NotAllowedError, no share targets...): copy instead.
    }
  }
  return (await copyText(text)) ? 'copied' : 'failed';
}

export async function copyText(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (e) {
      /* fall through to the legacy copy */
    }
  }
  return legacyCopy(text);
}

// Hidden textarea + execCommand('copy'): works in old browsers, on http:// and
// in many WebViews where the async clipboard API is blocked. iOS needs a real
// selection range on an editable element, hence contentEditable + range.
function legacyCopy(text) {
  let ta = null;
  try {
    ta = document.createElement('textarea');
    ta.value = text;
    ta.contentEditable = 'true';
    ta.readOnly = false;
    ta.setAttribute('aria-hidden', 'true');
    ta.style.cssText =
      'position:fixed;top:0;left:0;width:1px;height:1px;padding:0;border:0;opacity:0;font-size:16px;';
    document.body.appendChild(ta);
    ta.focus({ preventScroll: true });
    ta.select();
    ta.setSelectionRange(0, text.length);
    return document.execCommand('copy');
  } catch (e) {
    return false;
  } finally {
    if (ta && ta.parentNode) ta.parentNode.removeChild(ta);
    if (window.getSelection) window.getSelection().removeAllRanges();
  }
}
