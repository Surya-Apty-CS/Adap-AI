/**
 * Microphone permission page. Chrome can't show the microphone prompt inside a side panel, so the panel
 * opens this extension page once; the permission it gets belongs to the extension and the panel can then
 * listen. The microphone is released immediately; nothing is recorded here.
 */
const status = document.getElementById("status")!;
const show = (text: string, cls: string) => { status.textContent = text; status.className = cls; };

async function allow(): Promise<void> {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((t) => t.stop());
    show("Done. Go back to the side panel and press the microphone again. This tab closes in a moment.", "ok");
    void chrome.runtime.sendMessage({ type: "voice:mic-allowed" }).catch(() => {});
    setTimeout(() => window.close(), 2500);
  } catch (e) {
    const name = (e as DOMException).name;
    show(name === "NotFoundError" ? "No microphone was found on this computer."
      : "The microphone is blocked. Click the icon at the left of the address bar, allow the microphone for this extension, then press the button again.", "warn");
  }
}
document.getElementById("allow")!.addEventListener("click", () => void allow());
void allow(); // ask right away; the button is there if the prompt was dismissed

export {}; // a module: keeps its names out of the global scope
