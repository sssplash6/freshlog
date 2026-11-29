/**
 * The "Log it?" window Safari opens when a call ends, in place of the
 * notification Chrome shows. Both answers go to the service worker as the
 * popup's do, and the window closes.
 */
const id = new URLSearchParams(location.search).get("id");

const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

async function show() {
  const { calls = [] } = await chrome.storage.local.get("calls");
  const call = calls.find((c) => c.id === id);
  if (!call) {
    window.close();
    return;
  }
  const minutes = Math.round((call.end - call.start) / 60000);
  document.getElementById("title").textContent = `Call ended · ${minutes} min`;
  document.getElementById("when").textContent = `${clock(call.start)}–${clock(call.end)}`;
}

async function answer(status) {
  await chrome.runtime.sendMessage({ type: "resolve", id, status });
  window.close();
}

document.getElementById("log").addEventListener("click", () => answer("opened"));
document.getElementById("skip").addEventListener("click", () => answer("dismissed"));
show();
